import tls from 'node:tls';
import { validateOutboundUrl } from '@/lib/server-auth';
import { computeSslMilestone } from '@/lib/monitoring-core';
import type { SslAlertMilestone, SslStatus } from '@/lib/types';

export { computeSslMilestone };

export interface SslInspectionResult {
  skipped?: boolean;
  sslStatus: SslStatus;
  sslExpiresAtMs: number;
  sslValidFromMs: number;
  sslDaysRemaining: number;
  sslIssuer: string;
  sslSubject: string;
  sslError: string;
  sslFingerprint256: string;
  milestone: SslAlertMilestone;
}

const TLS_TIMEOUT_MS = 8000;

function empty(host: string, sslStatus: SslStatus, sslError: string): SslInspectionResult {
  return {
    sslStatus,
    sslExpiresAtMs: 0,
    sslValidFromMs: 0,
    sslDaysRemaining: 0,
    sslIssuer: sslStatus === 'not_https' ? 'None (HTTP)' : '',
    sslSubject: host.slice(0, 200),
    sslError: sslError.slice(0, 300),
    sslFingerprint256: '',
    milestone: computeSslMilestone(sslStatus, 0),
  };
}

/**
 * Socket errors that mean "could not reach the host" — not a certificate problem.
 * These must never trigger an "SSL invalid" alert; the uptime check covers them.
 */
const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
]);

function pickName(field: unknown): string {
  if (Array.isArray(field)) return String(field[0] ?? '');
  return typeof field === 'string' ? field : '';
}

/**
 * Inspect the TLS certificate a host presents: validity (chain + hostname),
 * issuer, subject and expiry date.
 */
export async function inspectSslCertificate(rawUrl: string, warnDays: number): Promise<SslInspectionResult> {
  const urlCheck = await validateOutboundUrl(rawUrl);
  if (!urlCheck.ok) return empty('', 'unknown', urlCheck.reason);

  const parsed = urlCheck.url;
  if (parsed.protocol !== 'https:') {
    return empty(parsed.hostname, 'not_https', 'Plain HTTP endpoint does not use TLS');
  }

  const host = parsed.hostname;
  const port = parsed.port ? Number(parsed.port) : 443;
  const effectiveWarnDays = Math.max(warnDays, 30);

  return new Promise<SslInspectionResult>((resolve) => {
    let settled = false;
    const done = (r: SslInspectionResult) => {
      if (settled) return;
      settled = true;
      resolve(r);
    };

    const socket = tls.connect(
      {
        host,
        port,
        // SNI must not be an IP literal.
        servername: /^[\d.]+$|:/.test(host) ? undefined : host,
        // We want to *see* bad certificates, not refuse them. Node still runs chain and
        // hostname verification and reports the outcome via socket.authorized.
        rejectUnauthorized: false,
      },
      () => {
        try {
          const cert = socket.getPeerCertificate(false);
          const authorized = socket.authorized;
          const authError = socket.authorizationError ? String(socket.authorizationError) : '';
          socket.end();

          if (!cert || !cert.valid_to) {
            done(empty(host, 'invalid', authError || 'No TLS certificate returned by peer'));
            return;
          }

          const nowMs = Date.now();
          const expiresAtMs = Date.parse(cert.valid_to);
          const validFromMs = cert.valid_from ? Date.parse(cert.valid_from) : 0;
          const daysRemaining = Number.isFinite(expiresAtMs) ? Math.floor((expiresAtMs - nowMs) / 86_400_000) : 0;

          const issuerOrg = pickName(cert.issuer?.O);
          const issuerCn = pickName(cert.issuer?.CN);
          const issuer =
            issuerOrg && issuerCn && issuerOrg !== issuerCn ? `${issuerOrg} (${issuerCn})` : issuerOrg || issuerCn || 'Unknown CA';
          const subject = pickName(cert.subject?.CN) || host;

          let sslStatus: SslStatus = 'valid';
          let sslError = '';
          if (!Number.isFinite(expiresAtMs) || nowMs > expiresAtMs) {
            sslStatus = 'expired';
            sslError = `Certificate expired on ${Number.isFinite(expiresAtMs) ? new Date(expiresAtMs).toISOString().slice(0, 10) : 'unknown date'}`;
          } else if (validFromMs && nowMs < validFromMs) {
            sslStatus = 'invalid';
            sslError = `Certificate not valid until ${new Date(validFromMs).toISOString().slice(0, 10)}`;
          } else if (!authorized) {
            sslStatus = 'invalid';
            sslError =
              authError === 'ERR_TLS_CERT_ALTNAME_INVALID'
                ? `Certificate does not cover ${host}`
                : authError === 'DEPTH_ZERO_SELF_SIGNED_CERT' || authError === 'SELF_SIGNED_CERT_IN_CHAIN'
                  ? 'Self-signed certificate'
                  : authError || 'TLS chain verification failed';
          } else if (daysRemaining <= effectiveWarnDays) {
            sslStatus = 'expiring_soon';
            sslError = `Certificate expires in ${daysRemaining} day${daysRemaining === 1 ? '' : 's'}`;
          }

          done({
            sslStatus,
            sslExpiresAtMs: Number.isFinite(expiresAtMs) ? Math.max(0, expiresAtMs) : 0,
            sslValidFromMs: Number.isFinite(validFromMs) ? Math.max(0, validFromMs) : 0,
            sslDaysRemaining: daysRemaining,
            sslIssuer: issuer.slice(0, 150),
            sslSubject: subject.slice(0, 200),
            sslError: sslError.slice(0, 300),
            sslFingerprint256: String(cert.fingerprint256 || '').slice(0, 100),
            milestone: computeSslMilestone(sslStatus, daysRemaining),
          });
        } catch (err) {
          socket.destroy();
          done(empty(host, 'unknown', err instanceof Error ? err.message : 'TLS inspection error'));
        }
      }
    );

    socket.setTimeout(TLS_TIMEOUT_MS, () => {
      socket.destroy();
      done(empty(host, 'unknown', `TLS handshake timed out after ${TLS_TIMEOUT_MS} ms`));
    });

    socket.on('error', (err: NodeJS.ErrnoException) => {
      socket.destroy();
      const code = String(err.code || '');
      if (NETWORK_ERROR_CODES.has(code)) {
        done(empty(host, 'unknown', `Could not reach ${host}:${port} for SSL scan (${code})`));
      } else {
        // Handshake-level failure (no TLS on port, protocol/cipher mismatch, alert from server).
        done(empty(host, 'invalid', `TLS handshake failed: ${err.message}`));
      }
    });
  });
}
