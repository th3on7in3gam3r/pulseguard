export declare const PROBE_USER_AGENT: string;
export declare const MAX_BODY_INSPECT_CHARS: number;
export declare const SIGNATURE_MAX_SKEW_MS: number;
export declare const REGION_FLY_MAP: Readonly<Record<string, string>>;
export declare const REGION_CODES: readonly string[];

export interface ProbeAttempt {
  status: 'up' | 'down' | 'degraded';
  httpCode: number;
  latencyMs: number;
  error: string;
}

export interface ProbeOutcome extends ProbeAttempt {
  attempts: number;
  startedAtMs: number;
  finishedAtMs: number;
}

export interface ProbeOptions {
  url: string;
  timeoutMs: number;
  keywordMode?: 'none' | 'substring' | 'json_key';
  keywordRule?: string;
  region?: string;
  degradedLatencyMs?: number;
}

export declare function regionFromFlyCode(flyRegion: string): string;
export declare function isPrivateOrBlockedIp(ip: string): boolean;
export declare function validateTargetUrl(
  rawUrl: string
): Promise<{ ok: true; url: URL } | { ok: false; reason: string }>;
export declare function validateResponseBody(
  bodyText: string,
  mode: 'none' | 'substring' | 'json_key',
  rule: string
): { ok: true } | { ok: false; reason: string };
export declare function attemptFetch(opts: ProbeOptions): Promise<ProbeAttempt>;
export declare function probeTarget(opts: ProbeOptions): Promise<ProbeOutcome>;
export declare function signPayload(secret: string, timestampMs: string | number, rawBody: string): string;
export declare function verifySignature(
  secret: string,
  timestampHeader: string | null | undefined,
  signatureHeader: string | null | undefined,
  rawBody: string,
  nowMs?: number
): boolean;
