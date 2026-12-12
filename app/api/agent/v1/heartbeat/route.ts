import { agentRoute } from '@/lib/server/network/http';
import { handleHeartbeat } from '@/lib/server/network/agent-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Every ~60 s. Returns config, pending commands, authorised ranges and the disable flag. */
export const POST = agentRoute((db, ctx, body) => handleHeartbeat(db, ctx, body));
