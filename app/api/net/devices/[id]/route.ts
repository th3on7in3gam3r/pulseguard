import { consoleRoute } from '@/lib/server/network/http';
import { updateDevice } from '@/lib/server/network/console-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** { trust?, label?, notes? } */
export const POST = consoleRoute<{ id: string }>('analyst', (c, body, p) =>
  updateDevice({ db: c.db, uid: c.uid, orgId: c.org.id, role: c.role }, p.id, body)
);
