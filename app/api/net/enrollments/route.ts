import { consoleRoute } from '@/lib/server/network/http';
import { createEnrollmentCode } from '@/lib/server/network/console-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Creates a 15-minute one-time code. The code is returned once and stored only as a hash. */
export const POST = consoleRoute('admin', (c, body) => createEnrollmentCode({ db: c.db, uid: c.uid, orgId: c.org.id, role: c.role }, body));
