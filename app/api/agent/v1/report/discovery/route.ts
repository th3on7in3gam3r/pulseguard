import { agentRoute } from '@/lib/server/network/http';
import { ingestDiscovery } from '@/lib/server/network/agent-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Device sightings for one authorised range. */
export const POST = agentRoute((db, ctx, body) => ingestDiscovery(db, ctx, body));
