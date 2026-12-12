import { consoleRoute } from '@/lib/server/network/http';
import { agentAction } from '@/lib/server/network/console-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** { action: 'scan_now' | 'disable' | 'enable' | 'disconnect' | 'revoke' | 'rename' | 'configure', ... } */
export const POST = consoleRoute<{ id: string }>('analyst', (c, body, p) =>
  agentAction({ db: c.db, uid: c.uid, orgId: c.org.id, role: c.role }, p.id, body)
);
