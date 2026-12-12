import { consoleRoute } from '@/lib/server/network/http';
import { updateEvent } from '@/lib/server/network/console-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** { action: 'acknowledge' | 'dismiss' | 'resolve' | 'reopen' } */
export const POST = consoleRoute<{ id: string }>('analyst', (c, body, p) =>
  updateEvent({ db: c.db, uid: c.uid, orgId: c.org.id, role: c.role }, p.id, body)
);
