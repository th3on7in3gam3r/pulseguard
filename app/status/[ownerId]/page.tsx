import Link from 'next/link';
import { StatusPageView } from '@/components/StatusPageView';

export default async function PublicStatusRoute({
  params,
}: {
  params: Promise<{ ownerId: string }>;
}) {
  const { ownerId } = await params;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="max-w-4xl mx-auto px-6 py-4 flex items-center justify-between gap-8">
          <Link
            href="/"
            className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
          >
            PulseGuard Uptime
          </Link>
          <Link
            href="/"
            className="text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 whitespace-nowrap shrink-0"
          >
            Open Monitoring Console
          </Link>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-6 py-10">
        <StatusPageView ownerId={ownerId} />
      </main>
    </div>
  );
}
