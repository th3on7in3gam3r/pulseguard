import { agentRoute } from '@/lib/server/network/http';
import { ackCommand } from '@/lib/server/network/agent-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = agentRoute((db, ctx, body, req) => ackCommand(db, ctx, req.nextUrl.pathname.split('/').at(-2) ?? '', body));
