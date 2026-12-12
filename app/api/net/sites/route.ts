import { consoleRoute } from '@/lib/server/network/http';
import { createSite } from '@/lib/server/network/console-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = consoleRoute('admin', (c, body) => createSite({ db: c.db, uid: c.uid, orgId: c.org.id, role: c.role }, body));
