import { enrollRoute } from '@/lib/server/network/http';
import { enrollAgent, type EnrollRequest } from '@/lib/server/network/agent-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** One-time code + public key → agent identity. Signed with the key being registered. */
export const POST = enrollRoute((db, body, raw, headers) => enrollAgent(db, body as unknown as EnrollRequest, raw, headers));
