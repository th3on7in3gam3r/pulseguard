import { consoleRoute } from '@/lib/server/network/http';
import { updateSite } from '@/lib/server/network/console-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** { action: 'authorize' | 'unauthorize', cidr, confirm } | { action: 'emergency', disabled } | { action: 'rename', name } */
export const POST = consoleRoute<{ id: string }>('analyst', (c, body, p) =>
  updateSite({ db: c.db, uid: c.uid, orgId: c.org.id, role: c.role }, p.id, body)
);
