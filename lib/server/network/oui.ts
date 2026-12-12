// Manufacturer lookup from the IEEE OUI registry (oui-data package, bundled
// offline). Loaded lazily on first use so routes that don't need it stay light.
import { createRequire } from 'node:module';

let table: Record<string, string> | null = null;

export function lookupVendor(prefix: string): string | undefined {
  if (!table) {
    try {
      const require = createRequire(import.meta.url);
      table = require('oui-data') as Record<string, string>;
    } catch (err) {
      // Never fail a discovery report over a missing lookup table: vendor becomes "Unknown".
      console.error('[network] OUI database unavailable', err);
      table = {};
    }
  }
  const entry = table[prefix.toUpperCase()];
  if (!entry) return undefined;
  const first = entry.split('\n')[0].trim();
  return first && first.toLowerCase() !== 'private' ? first.slice(0, 80) : undefined;
}
