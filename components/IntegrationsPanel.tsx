'use client';

import React, { useState } from 'react';
import {
  Smartphone,
  MessageSquare,
  BellRing,
  Webhook,
  Plus,
  Trash2,
  Send,
  Power,
} from 'lucide-react';
import {
  createIntegration,
  dispatchChannelAlerts,
  removeIntegration,
  updateIntegration,
} from '@/lib/monitor-store';
import { ApiTokensPanel } from '@/components/ApiTokensPanel';
import type {
  AlertEventType,
  AlertLog,
  ApiToken,
  Integration,
  IntegrationType,
  Monitor,
} from '@/lib/types';

interface IntegrationsPanelProps {
  ownerId: string;
  integrations: Integration[];
  alertLogs: AlertLog[];
  monitors: Monitor[];
  apiTokens: ApiToken[];
}

const CHANNEL_META: Record<
  IntegrationType,
  {
    label: string;
    placeholderTarget: string;
    targetLabel: string;
    secretLabel: string;
    secretPlaceholder: string;
    helper: string;
  }
> = {
  sms: {
    label: 'Instant SMS Alert',
    placeholderTarget: '+15551234567',
    targetLabel: 'Recipient Phone Number (E.164)',
    secretLabel: 'Optional SMS Gateway Webhook URL',
    secretPlaceholder: 'https://your-sms-gateway.example.com/send (or use Twilio Secrets)',
    helper:
      'Sends instant SMS via server-side Twilio credentials (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER) or a custom HTTPS SMS gateway.',
  },
  slack: {
    label: 'Slack Incoming Webhook',
    placeholderTarget: 'https://hooks.slack.com/services/T000/B000/XXXX',
    targetLabel: 'Slack Webhook URL',
    secretLabel: 'Channel Label (Optional)',
    secretPlaceholder: '#ops-alerts',
    helper: 'Posts structured Block Kit outage and recovery notifications directly to your Slack channel.',
  },
  pagerduty: {
    label: 'PagerDuty Events v2',
    placeholderTarget: '32-character Integration / Routing Key',
    targetLabel: 'PagerDuty Routing Key',
    secretLabel: 'Escalation Policy Label (Optional)',
    secretPlaceholder: 'Primary On-Call',
    helper: 'Triggers PagerDuty incidents on downtime and automatically resolves them using dedup_key on recovery.',
  },
  webhook: {
    label: 'Custom JSON Webhook',
    placeholderTarget: 'https://api.yourdomain.com/webhooks/uptime',
    targetLabel: 'HTTPS Webhook Endpoint',
    secretLabel: 'HMAC-SHA256 Signing Secret (Optional)',
    secretPlaceholder: 'Used to sign X-PulseGuard-Signature header',
    helper: 'Routes signed JSON event payloads to your own automation, incident bot, or SIEM endpoint.',
  },
};

export function IntegrationsPanel({
  ownerId,
  integrations,
  alertLogs,
  monitors,
  apiTokens,
}: IntegrationsPanelProps) {
  const [selectedType, setSelectedType] = useState<IntegrationType>('sms');
  const [name, setName] = useState('');
  const [target, setTarget] = useState('');
  const [secretHeader, setSecretHeader] = useState('');
  const [events, setEvents] = useState<AlertEventType[]>(['down', 'recovery', 'ssl_expiry']);
  const [submitting, setSubmitting] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const meta = CHANNEL_META[selectedType];

  function toggleEvent(ev: AlertEventType) {
    setEvents((prev) => {
      if (prev.includes(ev)) {
        return prev.length > 1 ? prev.filter((item) => item !== ev) : prev;
      }
      return [...prev, ev];
    });
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setFeedback(null);

    const cleanName = name.trim();
    const cleanTarget = target.trim();
    if (!cleanName) {
      setFormError('Please provide a label for this notification route.');
      return;
    }
    if (selectedType === 'sms' && !/^\+?[0-9\-\s]{7,20}$/.test(cleanTarget)) {
      setFormError('Enter a valid phone number (e.g. +15551234567).');
      return;
    }
    if (selectedType === 'slack' && !cleanTarget.startsWith('https://hooks.slack.com/')) {
      setFormError('Slack URL must start with https://hooks.slack.com/');
      return;
    }
    if (selectedType === 'webhook' && !/^https?:\/\/.+/.test(cleanTarget)) {
      setFormError('Custom webhook target must be a valid HTTP/HTTPS URL.');
      return;
    }
    if (selectedType === 'pagerduty' && (cleanTarget.length < 16 || cleanTarget.length > 64)) {
      setFormError('PagerDuty routing key should be 16–64 characters.');
      return;
    }

    setSubmitting(true);
    try {
      await createIntegration({
        ownerId,
        type: selectedType,
        name: cleanName,
        target: cleanTarget,
        events,
        secretHeader,
      });
      setName('');
      setTarget('');
      setSecretHeader('');
      setFeedback(`Added ${meta.label} route "${cleanName}".`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save integration');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleEnabled(channel: Integration) {
    await updateIntegration(channel, {
      type: channel.type,
      name: channel.name,
      target: channel.target,
      enabled: !channel.enabled,
      events: channel.events,
      secretHeader: channel.secretHeader,
    });
  }

  async function handleTestChannel(channel: Integration) {
    setTestingId(channel.id);
    setFeedback(null);
    try {
      const sampleMonitor = monitors[0];
      const summary = await dispatchChannelAlerts({
        ownerId,
        event: 'test',
        monitorId: sampleMonitor ? sampleMonitor.id : 'test',
        monitorName: sampleMonitor ? sampleMonitor.name : 'PulseGuard Test Probe',
        monitorUrl: sampleMonitor ? sampleMonitor.url : 'https://example.com',
        httpCode: 200,
        latencyMs: 118,
        cause: 'Manual integration verification test',
        incidentId: '',
        integrations: [channel],
      });
      setFeedback(`Test dispatched to "${channel.name}": ${summary}`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed to send test alert');
    } finally {
      setTestingId(null);
    }
  }

  const [testingAll, setTestingAll] = useState(false);
  const [testAllResult, setTestAllResult] = useState<string | null>(null);
  async function handleTestAll() {
    const targets = integrations.filter((i) => i.enabled);
    if (!targets.length) {
      setTestAllResult('No enabled channels yet — add one below, then test.');
      return;
    }
    setTestingAll(true);
    setTestAllResult(null);
    try {
      const sampleMonitor = monitors[0];
      const summary = await dispatchChannelAlerts({
        ownerId,
        event: 'test',
        monitorId: sampleMonitor ? sampleMonitor.id : 'test',
        monitorName: sampleMonitor ? sampleMonitor.name : 'PulseGuard Test Probe',
        monitorUrl: sampleMonitor ? sampleMonitor.url : 'https://example.com',
        httpCode: 200,
        latencyMs: 118,
        cause: 'Test alert from PulseGuard — if you can read this, this channel works.',
        incidentId: '',
        integrations: targets,
      });
      setTestAllResult(`Test sent to ${targets.length} channel${targets.length === 1 ? '' : 's'}: ${summary}`);
    } catch (err) {
      setTestAllResult(err instanceof Error ? err.message : 'Failed to send test alerts');
    } finally {
      setTestingAll(false);
    }
  }

  function renderChannelIcon(type: IntegrationType) {
    switch (type) {
      case 'sms':
        return <Smartphone className="w-4 h-4 text-slate-700 dark:text-slate-300 shrink-0" />;
      case 'slack':
        return <MessageSquare className="w-4 h-4 text-slate-700 dark:text-slate-300 shrink-0" />;
      case 'pagerduty':
        return <BellRing className="w-4 h-4 text-slate-700 dark:text-slate-300 shrink-0" />;
      case 'webhook':
        return <Webhook className="w-4 h-4 text-slate-700 dark:text-slate-300 shrink-0" />;
    }
  }

  return (
    <div className="space-y-6">
      {/* Quick test + severity legend */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Test your alerts</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Sends one clearly-labelled test message to every enabled channel. Results appear in History.
            </p>
          </div>
          <button
            type="button"
            onClick={handleTestAll}
            disabled={testingAll}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm sm:text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 disabled:opacity-60 shrink-0"
          >
            <BellRing className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
            {testingAll ? 'Sending…' : `Test all channels (${integrations.filter((i) => i.enabled).length})`}
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
          <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/60 dark:bg-red-950/20 p-3">
            <div className="font-semibold text-red-800 dark:text-red-300">Critical</div>
            <div className="text-slate-600 dark:text-slate-400">Down — confirmed by 3+ regions. Subscribe SMS / PagerDuty.</div>
          </div>
          <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/20 p-3">
            <div className="font-semibold text-amber-800 dark:text-amber-300">Warning</div>
            <div className="text-slate-600 dark:text-slate-400">SSL expiring (30/15/7 days) and degraded (slow or 1–2 regions failing). Slack / webhook is usually enough.</div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40 p-3">
            <div className="font-semibold text-slate-800 dark:text-slate-200">Info</div>
            <div className="text-slate-600 dark:text-slate-400">Recovery — only sent if you were alerted about the outage.</div>
          </div>
        </div>
        {testAllResult && (
          <p role="status" className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
            {testAllResult}
          </p>
        )}
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          Choose which severities each channel receives with its event checkboxes below. Per monitor you can also delay DOWN alerts (Edit) or mute alerts (⋯ menu).
        </p>
      </section>

      {/* Add Integration Form */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Notification Routing &amp; Integrations
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Route instant downtime and recovery alerts across SMS, Slack, PagerDuty, and custom webhooks.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-5">
          {(['sms', 'slack', 'pagerduty', 'webhook'] as IntegrationType[]).map((t) => {
            const active = selectedType === t;
            return (
              <button
                key={t}
                type="button"
                onClick={() => {
                  setSelectedType(t);
                  setFormError(null);
                }}
                className={`flex items-center justify-center gap-2 px-3 py-2.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100 dark:bg-slate-950 dark:text-slate-300 dark:border-slate-800 dark:hover:bg-slate-800'
                }`}
              >
                {t === 'sms' && <Smartphone className="w-3.5 h-3.5 shrink-0" />}
                {t === 'slack' && <MessageSquare className="w-3.5 h-3.5 shrink-0" />}
                {t === 'pagerduty' && <BellRing className="w-3.5 h-3.5 shrink-0" />}
                {t === 'webhook' && <Webhook className="w-3.5 h-3.5 shrink-0" />}
                <span>
                  {t === 'sms'
                    ? 'Instant SMS'
                    : t === 'slack'
                      ? 'Slack'
                      : t === 'pagerduty'
                        ? 'PagerDuty'
                        : 'Webhook'}
                </span>
              </button>
            );
          })}
        </div>

        <form onSubmit={handleAdd} className="space-y-4">
          <p className="text-xs text-slate-600 dark:text-slate-400">{meta.helper}</p>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label htmlFor="int-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Route Name
              </label>
              <input
                id="int-name"
                type="text"
                required
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={
                  selectedType === 'sms'
                    ? 'Primary On-Call Mobile'
                    : selectedType === 'slack'
                      ? 'Engineering Ops Channel'
                      : selectedType === 'pagerduty'
                        ? 'Production Escalation'
                        : 'Incident Automation Hook'
                }
                className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-200"
              />
            </div>

            <div>
              <label htmlFor="int-target" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                {meta.targetLabel}
              </label>
              <input
                id="int-target"
                type="text"
                required
                maxLength={500}
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                placeholder={meta.placeholderTarget}
                className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-200"
              />
            </div>

            <div>
              <label htmlFor="int-secret" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                {meta.secretLabel}
              </label>
              <input
                id="int-secret"
                type="text"
                maxLength={200}
                value={secretHeader}
                onChange={(e) => setSecretHeader(e.target.value)}
                placeholder={meta.secretPlaceholder}
                className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-200"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
            <div className="flex flex-wrap items-center gap-4">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Trigger Events:
              </span>
              {(
                [
                  'down',
                  'recovery',
                  'degraded',
                  'ssl_expiry',
                  ...(process.env.NEXT_PUBLIC_NETWORK_INTELLIGENCE === 'true' ? ['unknown_device', 'agent_offline'] : []),
                ] as AlertEventType[]
              ).map((ev) => (
                <label
                  key={ev}
                  className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={events.includes(ev)}
                    onChange={() => toggleEvent(ev)}
                    className="w-3.5 h-3.5 rounded border-slate-300 dark:border-slate-700"
                  />
                  <span>
                    {ev === 'down'
                      ? 'Outage Down'
                      : ev === 'recovery'
                        ? 'Recovery Up'
                        : ev === 'ssl_expiry'
                          ? 'SSL Expiry'
                          : ev === 'unknown_device'
                            ? 'New Network Device'
                            : ev === 'agent_offline'
                              ? 'Network Agent Offline'
                              : 'Degraded Latency'}
                  </span>
                </label>
              ))}
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{submitting ? 'Adding...' : 'Add Notification Route'}</span>
            </button>
          </div>

          {formError && <p className="text-xs text-red-600 dark:text-red-400 font-medium">{formError}</p>}
          {feedback && <p className="text-xs text-emerald-700 dark:text-emerald-400 font-medium">{feedback}</p>}
        </form>
      </section>

      {/* Configured Channels Table */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Configured Alert Channels ({integrations.length})
          </h3>
        </div>

        {integrations.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              No notification channels configured yet
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Add an SMS phone number, Slack webhook, PagerDuty routing key, or custom webhook above to receive instant alerts.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {integrations.map((channel) => (
              <div
                key={channel.id}
                className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-4 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2">
                    {renderChannelIcon(channel.type)}
                    <span className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                      {channel.name}
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      · {channel.type.toUpperCase()} · {channel.enabled ? 'Enabled' : 'Disabled'}
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 font-mono truncate">
                    {channel.type === 'pagerduty'
                      ? `Routing key ••••${channel.target.slice(-6)}`
                      : channel.target}{' '}
                    · Events: {channel.events.join(', ')}
                  </div>
                  {channel.lastStatus && (
                    <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      Last delivery: {channel.lastStatus}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleTestChannel(channel)}
                    disabled={testingId === channel.id}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{testingId === channel.id ? 'Sending...' : 'Send Test'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleToggleEnabled(channel)}
                    title={channel.enabled ? 'Disable route' : 'Enable route'}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                  >
                    <Power className="w-3.5 h-3.5" />
                    <span>{channel.enabled ? 'Active' : 'Paused'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => removeIntegration(channel.id)}
                    aria-label={`Remove ${channel.name}`}
                    className="p-2 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Notification Delivery Log */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Recent Notification Delivery Log
          </h3>
        </div>

        {alertLogs.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
            Dispatched SMS, Slack, PagerDuty, and webhook delivery receipts will appear here.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-4">Timestamp</th>
                  <th className="py-2.5 px-4">Channel</th>
                  <th className="py-2.5 px-4">Monitor</th>
                  <th className="py-2.5 px-4">Event</th>
                  <th className="py-2.5 px-4">Outcome</th>
                  <th className="py-2.5 px-4">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {alertLogs.slice(0, 20).map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {new Date(log.dispatchedAtMs).toLocaleString()}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {log.channelName} · {log.channelType.toUpperCase()}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {log.monitorName}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {log.event}
                    </td>
                    <td
                      className={`py-2.5 px-4 font-semibold whitespace-nowrap ${
                        log.deliveryStatus === 'sent'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : log.deliveryStatus === 'simulated'
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-red-700 dark:text-red-400'
                      }`}
                    >
                      {log.deliveryStatus === 'sent'
                        ? 'Delivered'
                        : log.deliveryStatus === 'simulated'
                          ? 'Preview Logged'
                          : 'Failed'}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400 max-w-xs truncate">
                      {log.detail}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Prometheus / Grafana Read-Only API Tokens */}
      <ApiTokensPanel
        ownerId={ownerId}
        apiTokens={apiTokens}
        monitors={monitors}
      />
    </div>
  );
}
