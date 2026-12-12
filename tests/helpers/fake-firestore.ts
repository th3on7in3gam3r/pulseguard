// Minimal in-memory stand-in for the slice of firebase-admin Firestore the runner uses.

type Data = Record<string, any>;

function isSentinel(v: any) {
  return v && typeof v === 'object' && v.constructor?.name?.includes('FieldValue');
}
function materialize(data: Data): Data {
  const out: Data = {};
  for (const [k, v] of Object.entries(data)) out[k] = isSentinel(v) ? { __serverTimestamp: true } : v;
  return out;
}

class Snap {
  constructor(public ref: Ref, private d: Data | undefined) {}
  get id() {
    return this.ref.id;
  }
  get exists() {
    return this.d !== undefined;
  }
  data() {
    return this.d ? { ...this.d } : undefined;
  }
  get(f: string) {
    return this.d?.[f];
  }
}

export class Ref {
  constructor(public store: Map<string, Data>, public path: string) {}
  get id() {
    return this.path.split('/').pop()!;
  }
  collection(name: string) {
    return new Query(this.store, `${this.path}/${name}`);
  }
  async get() {
    return new Snap(this, this.store.get(this.path));
  }
  async set(data: Data, opts?: { merge?: boolean }) {
    const prev = opts?.merge ? this.store.get(this.path) ?? {} : {};
    this.store.set(this.path, { ...prev, ...materialize(data) });
  }
  async update(data: Data) {
    const prev = this.store.get(this.path);
    if (!prev) throw new Error(`NOT_FOUND: ${this.path}`);
    this.store.set(this.path, { ...prev, ...materialize(data) });
  }
  async delete() {
    this.store.delete(this.path);
  }
}

class Query {
  private filters: Array<[string, '==' | '<', any]> = [];
  private order: [string, 'asc' | 'desc'] | null = null;
  private max = Infinity;
  constructor(private store: Map<string, Data>, private colPath: string) {}
  doc(id: string) {
    return new Ref(this.store, `${this.colPath}/${id}`);
  }
  where(f: string, op: '==' | '<', v: any) {
    const q = this.clone();
    q.filters.push([f, op, v]);
    return q;
  }
  orderBy(f: string, dir: 'asc' | 'desc' = 'asc') {
    const q = this.clone();
    q.order = [f, dir];
    return q;
  }
  limit(n: number) {
    const q = this.clone();
    q.max = n;
    return q;
  }
  private clone() {
    const q = new Query(this.store, this.colPath);
    q.filters = [...this.filters];
    q.order = this.order;
    q.max = this.max;
    return q;
  }
  async get() {
    const depth = this.colPath.split('/').length + 1;
    let docs = [...this.store.entries()]
      .filter(([p]) => p.startsWith(`${this.colPath}/`) && p.split('/').length === depth)
      .filter(([, d]) => this.filters.every(([f, op, v]) => (op === '<' ? d[f] < v : d[f] === v)))
      .map(([p, d]) => new Snap(new Ref(this.store, p), d));
    if (this.order) {
      const [f, dir] = this.order;
      docs.sort((a, b) => (dir === 'desc' ? b.get(f) - a.get(f) : a.get(f) - b.get(f)));
    }
    docs = docs.slice(0, this.max);
    return { docs, empty: docs.length === 0, size: docs.length };
  }
}

export class FakeFirestore {
  store = new Map<string, Data>();
  collection(name: string) {
    return new Query(this.store, name);
  }
  async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    const tx = {
      get: (r: Ref) => r.get(),
      set: (r: Ref, d: Data) => void r.set(d),
      delete: (r: Ref) => void r.delete(),
    };
    return fn(tx);
  }
  batch() {
    const ops: Array<() => Promise<void>> = [];
    return {
      set: (r: Ref, d: Data) => void ops.push(() => r.set(d)),
      update: (r: Ref, d: Data) => void ops.push(() => r.update(d).catch(() => undefined)),
      delete: (r: Ref) => void ops.push(() => r.delete()),
      commit: async () => {
        for (const op of ops) await op();
      },
    };
  }
  docs(prefix: string): Array<Record<string, any>> {
    return [...this.store.entries()].filter(([p]) => p.startsWith(prefix)).map(([p, d]) => ({ path: p, ...d }));
  }
}
