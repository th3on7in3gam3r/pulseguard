'use client';

import React, { useState } from 'react';
import { Activity, ArrowRight, CheckCircle2, Mail } from 'lucide-react';
import { useFirebaseAuth } from '@/components/FirebaseProvider';

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" className="w-4 h-4" aria-hidden="true">
      <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.2-2.1 3.5-5.2 3.5-8.7z" />
      <path fill="#34A853" d="M12 24c3.2 0 6-1.1 7.9-2.9l-3.9-3c-1.1.7-2.4 1.2-4 1.2-3.1 0-5.7-2.1-6.6-4.9h-4v3.1A12 12 0 0 0 12 24z" />
      <path fill="#FBBC05" d="M5.4 14.4a7.2 7.2 0 0 1 0-4.7V6.6h-4a12 12 0 0 0 0 10.9l4-3.1z" />
      <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.4 6.6l4 3.1C6.3 6.9 8.9 4.8 12 4.8z" />
    </svg>
  );
}

/** Personal sign-in: passwordless email link first, Google second. No marketing page. */
export function SignInView() {
  const { signInWithGoogle, sendEmailLink, emailLinkNeedsEmail, completeEmailLink, authError } = useFirebaseAuth();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim()) return;
    setBusy(true);
    try {
      if (emailLinkNeedsEmail) {
        await completeEmailLink(email);
      } else if (await sendEmailLink(email)) {
        setSentTo(email.trim());
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-[100dvh] flex flex-col items-center justify-center px-5 py-10 bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <div className="w-full max-w-sm space-y-6">
        <div className="flex items-center gap-2.5 justify-center">
          <span className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900">
            <Activity className="w-5 h-5" aria-hidden="true" />
          </span>
          <span className="text-lg font-bold tracking-tight">PulseGuard</span>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-5 shadow-sm">
          {sentTo ? (
            <div className="space-y-4 text-center">
              <CheckCircle2 className="w-10 h-10 mx-auto text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              <div className="space-y-1.5">
                <h1 className="text-base font-semibold">Check your inbox</h1>
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  We sent a sign-in link to <span className="font-medium text-slate-900 dark:text-slate-100">{sentTo}</span>.
                  Open it on this device and you&apos;re in — no password.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSentTo(null)}
                className="text-sm font-medium text-slate-700 dark:text-slate-300 underline underline-offset-2"
              >
                Use a different email
              </button>
            </div>
          ) : (
            <>
              <div className="space-y-1">
                <h1 className="text-base font-semibold">
                  {emailLinkNeedsEmail ? 'Confirm your email' : 'Sign in to your monitors'}
                </h1>
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  {emailLinkNeedsEmail
                    ? 'You opened the link on a different device. Enter the same email to finish signing in.'
                    : 'Get a one-tap sign-in link by email, or continue with Google.'}
                </p>
              </div>

              <form onSubmit={onSubmit} className="space-y-3">
                <label htmlFor="signin-email" className="sr-only">
                  Email address
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
                  <input
                    id="signin-email"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full pl-9 pr-3 py-3 text-base sm:text-sm bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-200"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold rounded-xl bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 disabled:opacity-60 transition-colors"
                >
                  <span>{busy ? 'Working…' : emailLinkNeedsEmail ? 'Finish signing in' : 'Email me a sign-in link'}</span>
                  {!busy && <ArrowRight className="w-4 h-4" aria-hidden="true" />}
                </button>
              </form>

              {!emailLinkNeedsEmail && (
                <>
                  <div className="flex items-center gap-3 text-xs text-slate-400">
                    <span className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
                    <span>or</span>
                    <span className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
                  </div>
                  <button
                    type="button"
                    onClick={signInWithGoogle}
                    className="w-full inline-flex items-center justify-center gap-2.5 px-4 py-3 text-sm font-medium rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                  >
                    <GoogleMark />
                    <span>Continue with Google</span>
                  </button>
                </>
              )}
            </>
          )}

          {authError && (
            <p role="alert" className="text-sm text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-lg px-3 py-2">
              {authError}
            </p>
          )}
        </div>

        <p className="text-center text-xs text-slate-500 dark:text-slate-400">
          You stay signed in on this device until you sign out.
        </p>
      </div>
    </div>
  );
}
