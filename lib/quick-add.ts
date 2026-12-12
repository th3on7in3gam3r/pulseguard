/** Accepts "example.com", "www.example.com/health", "http://…" and returns a full URL + friendly name. */
export function parseQuickUrl(raw: string): { url: string; name: string } | { error: string } {
  const input = raw.trim();
  if (!input) return { error: 'Paste a website address.' };
  const withScheme = /^https?:\/\//i.test(input) ? input : `https://${input}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { error: 'That doesn’t look like a website address.' };
  }
  if (!parsed.hostname.includes('.')) return { error: 'Include the full domain, e.g. example.com' };
  const host = parsed.hostname.replace(/^www\./, '');
  const path = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
  const name = `${host}${path}`.slice(0, 100);
  return { url: parsed.toString().slice(0, 500), name };
}
