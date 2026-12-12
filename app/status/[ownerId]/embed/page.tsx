import { StatusEmbedCard, type EmbedMode, type EmbedTheme } from '@/components/StatusEmbedCard';

export default async function PublicStatusEmbedPage({
  params,
  searchParams,
}: {
  params: Promise<{ ownerId: string }>;
  searchParams: Promise<{ mode?: string; theme?: string; compact?: string }>;
}) {
  const { ownerId } = await params;
  const sp = await searchParams;

  const mode: EmbedMode = sp.mode === 'badge' ? 'badge' : 'card';
  const theme: EmbedTheme =
    sp.theme === 'light' || sp.theme === 'dark' ? sp.theme : 'auto';
  const compact = sp.compact === 'true';

  return (
    <main
      className={`min-h-screen bg-transparent flex items-start justify-center ${
        mode === 'badge' ? 'p-1.5' : 'p-3'
      }`}
    >
      <StatusEmbedCard
        ownerId={ownerId}
        mode={mode}
        theme={theme}
        compact={compact}
      />
    </main>
  );
}
