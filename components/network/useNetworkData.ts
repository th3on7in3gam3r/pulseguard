'use client';

import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import type { Agent, Device, NetworkSample, SecurityEvent, Site } from '@/lib/network/types';

export interface NetworkData {
  loading: boolean;
  error: string | null;
  sites: Site[];
  agents: Agent[];
  devices: Device[];
  events: SecurityEvent[];
  samples: NetworkSample[];
}

/**
 * Live, read-only listeners on the user's network data (personal org = uid).
 * Writes never happen here: they go through /api/net/* so they are authorised
 * and audit-logged server-side.
 */
export function useNetworkData(user: User | null): NetworkData {
  const [state, setState] = useState<NetworkData>({
    loading: true,
    error: null,
    sites: [],
    agents: [],
    devices: [],
    events: [],
    samples: [],
  });

  useEffect(() => {
    if (!user) return;
    const orgId = user.uid;
    const pending = new Set(['sites', 'agents', 'devices', 'events', 'samples']);
    const listen = <K extends keyof NetworkData>(name: string, key: K, coll: string) =>
      onSnapshot(
        query(collection(db, coll), where('orgId', '==', orgId)),
        (snap) => {
          pending.delete(name);
          setState((s) => ({
            ...s,
            loading: pending.size > 0,
            [key]: snap.docs.map((d) => ({ id: d.id, ...d.data() })) as NetworkData[K],
          }));
        },
        (err) => {
          pending.delete(name);
          setState((s) => ({
            ...s,
            loading: pending.size > 0,
            error: /permission/i.test(err.message)
              ? 'Firestore rules for Network Intelligence are not deployed yet (npx firebase deploy --only firestore).'
              : err.message,
          }));
        }
      );
    const unsubs = [
      listen('sites', 'sites', 'sites'),
      listen('agents', 'agents', 'agents'),
      listen('devices', 'devices', 'devices'),
      listen('events', 'events', 'security_events'),
      listen('samples', 'samples', 'network_samples'),
    ];
    return () => unsubs.forEach((u) => u());
  }, [user]);

  return state;
}

/** Authenticated call to the console API. Throws with the server's message. */
export async function netApi(user: User, path: string, body: Record<string, unknown>) {
  const token = await user.getIdToken();
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(String(json.error || `Request failed (HTTP ${res.status})`));
  return json;
}
