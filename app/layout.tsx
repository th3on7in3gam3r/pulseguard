import type { Metadata } from 'next';
import { Plus_Jakarta_Sans, DM_Sans, JetBrains_Mono } from 'next/font/google';
import './globals.css';
import { FirebaseProvider } from '@/components/FirebaseProvider';

const jakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-jakarta',
});

const dmSans = DM_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-dm-sans',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-mono',
});

export const metadata: Metadata = {
  title: 'PulseGuard Uptime — Website Monitoring & Instant Incident Alerts',
  description:
    'Real-time website uptime monitoring with instant SMS alerts, Slack, PagerDuty, custom webhooks, automated 30-second recovery checks, public status pages, and downloadable CSV incident logs.',
  openGraph: {
    title: 'PulseGuard Uptime — Website Monitoring & Instant Incident Alerts',
    description:
      'Real-time website uptime monitoring with instant SMS alerts, Slack, PagerDuty, custom webhooks, automated 30-second recovery checks, and downloadable CSV reports.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'PulseGuard Uptime',
    description:
      'Real-time website uptime monitoring with instant SMS alerts, automated 30-second recovery checks, and CSV incident reporting.',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${jakarta.variable} ${dmSans.variable} ${jetbrainsMono.variable}`}
      suppressHydrationWarning
    >
      <body
        className="min-h-screen bg-slate-50 text-slate-900 antialiased dark:bg-slate-950 dark:text-slate-100"
        suppressHydrationWarning
      >
        <FirebaseProvider>{children}</FirebaseProvider>
      </body>
    </html>
  );
}
