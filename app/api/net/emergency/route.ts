import { consoleRoute } from '@/lib/server/network/http';
import { setOrgEmergency } from '@/lib/server/network/console-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** { disabled: boolean } — stops every agent in your org on its next heartbeat. */
export const POST = consoleRoute('analyst', (c, body) =>
  setOrgEmergency({ db: c.db, uid: c.uid, orgId: c.org.id, role: c.role }, body.disabled === true)
);
