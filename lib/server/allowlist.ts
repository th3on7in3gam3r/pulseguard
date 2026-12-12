// Optional private-instance allowlist. Set ALLOWED_EMAILS="me@example.com,partner@example.com".
// When set, only these accounts can use the server APIs (checks, alerts, tokens), and the
// scheduler only runs monitors owned by these accounts. Unset = anyone who signs in.

export function allowedEmails(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.ALLOWED_EMAILS || '')
    .split(/[,\s]+/)
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function isEmailAllowed(email: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  const list = allowedEmails(env);
  if (list.length === 0) return true;
  return Boolean(email) && list.includes(String(email).trim().toLowerCase());
}
