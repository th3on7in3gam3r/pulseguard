'use client';

import React from 'react';
import { motion } from 'motion/react';
import {
  Activity,
  Bell,
  FileSpreadsheet,
  Globe,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { useFirebaseAuth } from '@/components/FirebaseProvider';

export function LandingView() {
  const { signInWithGoogle, authError } = useFirebaseAuth();

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* 3-Zone Top Bar Contract */}
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between gap-8">
          <a
            href="#"
            className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
          >
            PulseGuard Uptime
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-400">
            <a
              href="#capabilities"
              className="hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              Monitoring
            </a>
            <a
              href="#recovery-loop"
              className="hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              30s Recovery
            </a>
            <a
              href="#integrations"
              className="hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              Integrations
            </a>
            <a
              href="#reporting"
              className="hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              CSV Reports
            </a>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={signInWithGoogle}
              className="px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0"
            >
              Sign in with Google
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <main className="max-w-6xl mx-auto px-6 py-16 space-y-20">
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-stretch">
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
            className="lg:col-span-7 flex flex-col justify-center space-y-6"
          >
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Website Reliability · Instant SMS Alerts · Automated Incident Recovery
            </p>
            <h1 className="text-4xl sm:text-5xl font-bold tracking-tight text-slate-900 dark:text-slate-100 text-balance leading-[1.12]">
              Know the second your website drops, and track every ping until recovery.
            </h1>
            <p className="text-base text-slate-600 dark:text-slate-400 max-w-xl leading-relaxed">
              Monitor production endpoints with real-time latency charts, instant SMS notifications,
              Slack and PagerDuty routing, automatic 30-second outage re-pings, live public status
              pages, and downloadable CSV incident logs.
            </p>

            <div className="flex flex-wrap items-center gap-4 pt-2">
              <button
                type="button"
                onClick={signInWithGoogle}
                className="px-6 py-3 text-sm font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 transition-colors"
              >
                Open Monitoring Console
              </button>
              <a
                href="#recovery-loop"
                className="px-5 py-3 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-900 transition-colors"
              >
                How 30s Recovery Works
              </a>
            </div>

            {authError && (
              <p className="text-xs text-red-600 dark:text-red-400 font-medium">{authError}</p>
            )}
          </motion.div>

          {/* Architectural Status Preview */}
          <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col justify-between space-y-6">
            <div className="space-y-1 border-b border-slate-100 dark:border-slate-800 pb-4">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Incident Automation Sequence
              </div>
              <div className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Outage Detection to Resolution
              </div>
            </div>

            <div className="space-y-4 text-sm">
              <div className="flex items-start justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-3">
                <div>
                  <div className="font-medium text-slate-900 dark:text-slate-100">
                    1. Endpoint Failure Detected
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    HTTP 5xx or timeout opens an incident record
                  </div>
                </div>
                <span className="font-mono text-xs text-red-700 dark:text-red-400 font-semibold whitespace-nowrap">
                  0.0s
                </span>
              </div>

              <div className="flex items-start justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-3">
                <div>
                  <div className="font-medium text-slate-900 dark:text-slate-100">
                    2. Instant Multi-Channel Alerts
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    SMS, Slack, PagerDuty &amp; Webhooks fire immediately
                  </div>
                </div>
                <span className="font-mono text-xs text-slate-700 dark:text-slate-300 font-semibold whitespace-nowrap">
                  &lt; 1s
                </span>
              </div>

              <div className="flex items-start justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-3">
                <div>
                  <div className="font-medium text-slate-900 dark:text-slate-100">
                    3. Public Status Page Update
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Shareable status page reflects active outage banner
                  </div>
                </div>
                <span className="font-mono text-xs text-amber-700 dark:text-amber-400 font-semibold whitespace-nowrap">
                  Live
                </span>
              </div>

              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="font-medium text-slate-900 dark:text-slate-100">
                    4. 30-Second Auto-Retry Loop
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Pings every 30s until HTTP 2xx recovery &amp; CSV log
                  </div>
                </div>
                <span className="font-mono text-xs text-emerald-700 dark:text-emerald-400 font-semibold whitespace-nowrap">
                  30s Loop
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Capabilities Grid */}
        <section id="capabilities" className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-2.5">
            <Activity className="w-5 h-5 text-slate-900 dark:text-slate-100" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Real-Time Status &amp; Charts
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              Track HTTP status codes, 30-day uptime bars, and P95 response latency graphs with
              clean tabular numerals.
            </p>
          </div>

          <div
            id="recovery-loop"
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-2.5"
          >
            <RefreshCw className="w-5 h-5 text-slate-900 dark:text-slate-100" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              30-Second Recovery Pings
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              When a site goes down, PulseGuard switches to a 30-second probe cadence automatically
              until healthy recovery is confirmed.
            </p>
          </div>

          <div
            id="integrations"
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-2.5"
          >
            <Bell className="w-5 h-5 text-slate-900 dark:text-slate-100" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              SMS, Slack, PagerDuty &amp; Webhooks
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              Dispatch instant SMS notifications alongside Slack Block Kit alerts, PagerDuty Events
              v2 triggers/resolves, and HMAC-signed webhooks.
            </p>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-2.5">
            <Globe className="w-5 h-5 text-slate-900 dark:text-slate-100" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Public Status Page
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              Every workspace publishes a clean, shareable public status page that updates
              automatically during outages and recoveries.
            </p>
          </div>

          <div
            id="reporting"
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-2.5"
          >
            <FileSpreadsheet className="w-5 h-5 text-slate-900 dark:text-slate-100" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Downloadable CSV Reports
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              Export every downtime incident with start/resolution UTC timestamps, duration, HTTP
              codes, retry counts, and alert summaries.
            </p>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-2.5">
            <ShieldCheck className="w-5 h-5 text-slate-900 dark:text-slate-100" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Server-Side Probes &amp; Safe Isolation
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              HTTP checks and webhook dispatches run securely on the server with owner-isolated
              persistence in Firestore.
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}
