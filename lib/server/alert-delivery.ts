// Alert channel delivery (SMS/Twilio, Slack, PagerDuty, signed webhooks).
// Shared by the dashboard dispatch API and the server-side scheduler.

import crypto from 'node:crypto';
import { validateOutboundUrl } from '@/lib/server-auth';
import type { AlertLogEvent, DeliveryStatus, IntegrationType } from '@/lib/types';

export interface ChannelDispatchInput {
  id: string;
  type: IntegrationType;
  name: string;
  target: string;
  secretHeader?: string;
}

export interface DispatchPayload {
  event: AlertLogEvent;
  monitorId: string;
  monitorName: string;
  monitorUrl: string;
  httpCode: number;
  latencyMs: number;
  cause: string;
  incidentId?: string;
  channels?: ChannelDispatchInput[];
}

export interface ChannelDispatchResult {
  channelId: string;
  channelType: IntegrationType;
  channelName: string;
  deliveryStatus: DeliveryStatus;
  detail: string;
  dispatchedAtMs: number;
}

async function dispatchSms(
  channel: ChannelDispatchInput,
  messageBody: string,
  payload: DispatchPayload
): Promise<Omit<ChannelDispatchResult, 'channelId' | 'channelType' | 'channelName' | 'dispatchedAtMs'>> {
  const sid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const token = process.env.TWILIO_AUTH_TOKEN?.trim();
  const fromNumber = process.env.TWILIO_FROM_NUMBER?.trim();

  if (sid && token && fromNumber) {
    try {
      const form = new URLSearchParams({
        To: channel.target.trim(),
        From: fromNumber,
        Body: messageBody,
      });
      const auth = Buffer.from(`${sid}:${token}`).toString('base64');
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      });
      if (res.ok) {
        return {
          deliveryStatus: 'sent',
          detail: `SMS delivered via Twilio to ${channel.target}`,
        };
      }
      const errText = await res.text();
      return {
        deliveryStatus: 'failed',
        detail: `Twilio error (${res.status}): ${errText.slice(0, 180)}`,
      };
    } catch (err) {
      return {
        deliveryStatus: 'failed',
        detail: `SMS network error: ${err instanceof Error ? err.message.slice(0, 180) : 'Unknown error'}`,
      };
    }
  }

  // Optional custom SMS webhook gateway in secretHeader
  if (channel.secretHeader && /^https?:\/\//i.test(channel.secretHeader.trim())) {
    const urlCheck = await validateOutboundUrl(channel.secretHeader.trim());
    if (!urlCheck.ok) {
      return { deliveryStatus: 'failed', detail: `SMS gateway blocked: ${urlCheck.reason}` };
    }
    try {
      const res = await fetch(urlCheck.url.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: channel.target,
          message: messageBody,
          event: payload.event,
          monitorName: payload.monitorName,
          monitorUrl: payload.monitorUrl,
        }),
      });
      if (res.ok) {
        return {
          deliveryStatus: 'sent',
          detail: `SMS dispatched via gateway to ${channel.target} (HTTP ${res.status})`,
        };
      }
      return {
        deliveryStatus: 'failed',
        detail: `SMS gateway returned HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        deliveryStatus: 'failed',
        detail: `SMS gateway error: ${err instanceof Error ? err.message.slice(0, 180) : 'Failed'}`,
      };
    }
  }

  return {
    deliveryStatus: 'simulated',
    detail: `SMS queued for ${channel.target}: "${messageBody.slice(0, 180)}" (set TWILIO_* Secrets for live carrier delivery)`,
  };
}

async function dispatchSlack(
  channel: ChannelDispatchInput,
  payload: DispatchPayload
): Promise<Omit<ChannelDispatchResult, 'channelId' | 'channelType' | 'channelName' | 'dispatchedAtMs'>> {
  const urlCheck = await validateOutboundUrl(channel.target, ['hooks.slack.com', 'hooks.slack-gov.com']);
  if (!urlCheck.ok) {
    return { deliveryStatus: 'failed', detail: `Slack webhook invalid: ${urlCheck.reason}` };
  }

  const label =
    payload.event === 'down'
      ? 'DOWNTIME ALERT'
      : payload.event === 'recovery'
        ? 'SERVICE RECOVERED'
        : payload.event === 'ssl_expiry'
          ? 'SSL CERTIFICATE WARNING'
          : payload.event === 'degraded'
            ? 'DEGRADED LATENCY'
            : payload.event === 'unknown_device'
              ? 'NEW DEVICE ON NETWORK'
              : payload.event === 'agent_offline'
                ? 'NETWORK AGENT OFFLINE'
                : 'TEST NOTIFICATION';

  const slackBody = {
    text: `[${label}] ${payload.monitorName} (${payload.monitorUrl})`,
    blocks: [
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: `${label}: ${payload.monitorName}`,
        },
      },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: `*Target URL:*\n${payload.monitorUrl}` },
          { type: 'mrkdwn', text: `*HTTP Status:*\n${payload.httpCode || 'Timeout / Unreachable'}` },
          { type: 'mrkdwn', text: `*Latency:*\n${payload.latencyMs} ms` },
          { type: 'mrkdwn', text: `*Detail:*\n${payload.cause || 'Nominal'}` },
        ],
      },
    ],
  };

  try {
    const res = await fetch(urlCheck.url.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(slackBody),
    });
    if (res.ok) {
      return { deliveryStatus: 'sent', detail: `Slack webhook delivered (HTTP ${res.status})` };
    }
    return { deliveryStatus: 'failed', detail: `Slack rejected payload (HTTP ${res.status})` };
  } catch (err) {
    return {
      deliveryStatus: 'failed',
      detail: `Slack request failed: ${err instanceof Error ? err.message.slice(0, 180) : 'Error'}`,
    };
  }
}

async function dispatchPagerDuty(
  channel: ChannelDispatchInput,
  payload: DispatchPayload
): Promise<Omit<ChannelDispatchResult, 'channelId' | 'channelType' | 'channelName' | 'dispatchedAtMs'>> {
  const routingKey = channel.target.trim();
  if (routingKey.length < 16 || routingKey.length > 64) {
    return { deliveryStatus: 'failed', detail: 'Invalid PagerDuty Events v2 routing key length' };
  }

  const eventAction = payload.event === 'recovery' ? 'resolve' : 'trigger';
  const severity =
    payload.event === 'down'
      ? 'critical'
      : payload.event === 'degraded' ||
          payload.event === 'ssl_expiry' ||
          payload.event === 'unknown_device' ||
          payload.event === 'agent_offline'
        ? 'warning'
        : 'info';

  const pdBody = {
    routing_key: routingKey,
    event_action: eventAction,
    dedup_key:
      payload.event === 'ssl_expiry'
        ? `pulseguard-ssl-${payload.monitorId}`
        : `pulseguard-${payload.monitorId}`,
    payload: {
      summary: `[PulseGuard] ${payload.monitorName} (${payload.monitorUrl}) - ${payload.cause || payload.event}`,
      source: payload.monitorUrl,
      severity,
      custom_details: {
        http_code: payload.httpCode,
        latency_ms: payload.latencyMs,
        incident_id: payload.incidentId || '',
      },
    },
  };

  try {
    const res = await fetch('https://events.pagerduty.com/v2/enqueue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pdBody),
    });
    if (res.ok) {
      return {
        deliveryStatus: 'sent',
        detail: `PagerDuty Events v2 ${eventAction} accepted (HTTP ${res.status})`,
      };
    }
    return { deliveryStatus: 'failed', detail: `PagerDuty error (HTTP ${res.status})` };
  } catch (err) {
    return {
      deliveryStatus: 'failed',
      detail: `PagerDuty request failed: ${err instanceof Error ? err.message.slice(0, 180) : 'Error'}`,
    };
  }
}

async function dispatchWebhook(
  channel: ChannelDispatchInput,
  payload: DispatchPayload
): Promise<Omit<ChannelDispatchResult, 'channelId' | 'channelType' | 'channelName' | 'dispatchedAtMs'>> {
  const urlCheck = await validateOutboundUrl(channel.target);
  if (!urlCheck.ok) {
    return { deliveryStatus: 'failed', detail: `Webhook URL blocked: ${urlCheck.reason}` };
  }

  const webhookPayload = JSON.stringify({
    event: `monitor.${payload.event}`,
    monitorId: payload.monitorId,
    monitorName: payload.monitorName,
    monitorUrl: payload.monitorUrl,
    httpCode: payload.httpCode,
    latencyMs: payload.latencyMs,
    cause: payload.cause,
    incidentId: payload.incidentId || null,
    timestamp: new Date().toISOString(),
  });

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'PulseGuard-Webhook/1.0',
  };

  if (channel.secretHeader && channel.secretHeader.trim().length > 0) {
    const sig = crypto
      .createHmac('sha256', channel.secretHeader.trim())
      .update(webhookPayload)
      .digest('hex');
    headers['X-PulseGuard-Signature'] = `sha256=${sig}`;
  }

  try {
    const res = await fetch(urlCheck.url.toString(), {
      method: 'POST',
      headers,
      body: webhookPayload,
    });
    if (res.ok) {
      return { deliveryStatus: 'sent', detail: `Webhook delivered (HTTP ${res.status})` };
    }
    return { deliveryStatus: 'failed', detail: `Webhook returned HTTP ${res.status}` };
  } catch (err) {
    return {
      deliveryStatus: 'failed',
      detail: `Webhook failed: ${err instanceof Error ? err.message.slice(0, 180) : 'Network error'}`,
    };
  }
}

export async function deliverToChannels(
  payload: DispatchPayload,
  inputChannels: ChannelDispatchInput[]
): Promise<ChannelDispatchResult[]> {
  const channels = inputChannels.slice(0, 20);
  const messageBody =
    payload.event === 'down'
      ? `PulseGuard ALERT: ${payload.monitorName} (${payload.monitorUrl}) is DOWN (${payload.cause}). Auto-pinging every 30s until recovery.`
      : payload.event === 'recovery'
        ? `PulseGuard RECOVERED: ${payload.monitorName} (${payload.monitorUrl}) is back UP (HTTP ${payload.httpCode}, ${payload.latencyMs}ms).`
        : payload.event === 'ssl_expiry'
          ? `PulseGuard SSL WARNING: ${payload.monitorName} (${payload.monitorUrl}) — ${payload.cause}.`
          : payload.event === 'degraded'
            ? `PulseGuard DEGRADED: ${payload.monitorName} (${payload.cause || `latency ${payload.latencyMs}ms`}).`
            : payload.event === 'unknown_device'
              ? `PulseGuard NETWORK: ${payload.monitorName} on ${payload.monitorUrl} — ${payload.cause}`
              : payload.event === 'agent_offline'
                ? `PulseGuard NETWORK: ${payload.monitorName} (${payload.monitorUrl}) — ${payload.cause}`
                : `PulseGuard TEST: Instant notification routing verified for ${payload.monitorName}.`;

  const results: ChannelDispatchResult[] = await Promise.all(
    channels.map(async (channel) => {
      const dispatchedAtMs = Date.now();
      let outcome: Omit<
        ChannelDispatchResult,
        'channelId' | 'channelType' | 'channelName' | 'dispatchedAtMs'
      >;

      switch (channel.type) {
        case 'sms':
          outcome = await dispatchSms(channel, messageBody, payload);
          break;
        case 'slack':
          outcome = await dispatchSlack(channel, payload);
          break;
        case 'pagerduty':
          outcome = await dispatchPagerDuty(channel, payload);
          break;
        case 'webhook':
          outcome = await dispatchWebhook(channel, payload);
          break;
        default:
          outcome = { deliveryStatus: 'failed', detail: 'Unsupported channel type' };
      }

      return {
        channelId: channel.id,
        channelType: channel.type,
        channelName: channel.name,
        deliveryStatus: outcome.deliveryStatus,
        detail: outcome.detail.slice(0, 500),
        dispatchedAtMs,
      };
    })
  );

  return results;
}
