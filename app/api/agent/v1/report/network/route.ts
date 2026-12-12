import { agentRoute } from '@/lib/server/network/http';
import { ingestNetworkReport } from '@/lib/server/network/agent-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Connectivity, latency, loss, gateway and DNS facts (every ~5 min). */
export const POST = agentRoute((db, ctx, body) => ingestNetworkReport(db, ctx, body));
