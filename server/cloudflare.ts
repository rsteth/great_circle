import { ALLOWED_ORIGIN, BODY_LIMIT, createRoutingHandler } from './routing-http';
import { createRoutingGuard, emptyCounter, type GuardStore, type StoredCounter } from './guard';

type Secret = { get(): Promise<string> };
type Storage = {
 sql: { exec<T = Record<string, unknown>>(query: string, ...params: (string | number | null)[]): { toArray(): T[] } };
 transactionSync<T>(f: () => T): T;
 getAlarm(): Promise<number | null>;
 setAlarm(time: number): Promise<void>;
};
type Env = {
 ROUTING_COORDINATOR: { idFromName(name: string): unknown; get(id: unknown): { fetch(request: Request): Promise<Response> } };
 ORS_KEY?: Secret;
 ROUTING_ENABLED?: string;
};
// The optional one-shot release check accepts only the exact public intersection
// from the saved LA fixture. A single durable claim survives cold starts.
const CANARY_SETTINGS = '{"center":{"lat":34.032482851313,"lon":-118.374328230684},"start":{"lat":34.01899304585713,"lon":-118.374328230684},"radiusM":2026,"targetKm":9.42477796076938,"tolerance":0.3,"surface":"mixed","style":"balanced","circleRadiusM":1500}';
function stage(env: Env) {
 return env.ROUTING_ENABLED === 'true' ? 'open' : env.ROUTING_ENABLED === 'canary' ? 'canary' : 'closed';
}
const CORS = {
 'Access-Control-Allow-Origin': ALLOWED_ORIGIN, 'Access-Control-Allow-Methods': 'POST, OPTIONS',
 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Expose-Headers': 'Retry-After', Vary: 'Origin',
};
const baseHeaders = { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff' };
const WINDOW_MS = 26 * 3600 * 1000;
function reply(status: number, body: unknown, origin?: string | null) {
 return new Response(body === null ? null : JSON.stringify(body), { status, headers: { ...baseHeaders, ...(origin === ALLOWED_ORIGIN ? CORS : {}) } });
}
function fail(status: number, message: string, origin?: string | null, requestId = '') {
 return reply(status, { status: status < 500 ? 'invalid-request' : 'unavailable', requestId, message, requests:0, providerRequests:0 }, origin);
}
export function createSqliteGuardStore(storage: Storage, enabled: boolean): GuardStore {
 storage.sql.exec('CREATE TABLE IF NOT EXISTS routing_quota (id TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER)');
 storage.sql.exec('CREATE INDEX IF NOT EXISTS routing_expiry ON routing_quota (expires_at) WHERE expires_at IS NOT NULL');
 const read = (id: string): StoredCounter | undefined => {
  const row = storage.sql.exec<{ value: string }>('SELECT value FROM routing_quota WHERE id = ?', id).toArray()[0];
  if (id === 'control') return { counter: row ? JSON.parse(row.value) : emptyCounter(), enabled };
  return row ? { counter: JSON.parse(row.value) } : undefined;
 };
 return {
  async read(id, signal) { signal.throwIfAborted(); return read(id); },
  async compareAndSet(id, previous, next, signal) {
   signal.throwIfAborted();
   // Arm before committing the first client row so an alarm failure cannot leave
   // a committed pseudonymous counter without any expiry wakeup.
   if (id !== 'control' && await storage.getAlarm() === null) await storage.setAlarm(next.counter.lastAt + WINDOW_MS);
   signal.throwIfAborted();
   return storage.transactionSync(() => {
    const current = read(id);
    if (current?.counter.revision !== previous?.counter.revision || (id === 'control' && current?.enabled !== true)) return false;
    storage.sql.exec('INSERT INTO routing_quota (id,value,expires_at) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value,expires_at=excluded.expires_at',
     id, JSON.stringify(next.counter), id === 'control' ? null : next.counter.lastAt + WINDOW_MS);
    return true;
   });
  },
 };
}
export class RoutingCoordinator {
 readonly handler: ReturnType<typeof createRoutingHandler>;
 constructor(private readonly state: {storage: Storage}, private readonly env: Env) {
  this.handler = createRoutingHandler({
   guard: createRoutingGuard(createSqliteGuardStore(state.storage, stage(env) !== 'closed')),
   // Workerd does not implement redirect:'error'. Manual redirects preserve
   // the same boundary: the ORS authorization header never follows a redirect.
   client: async (input, init) => {
    const response = await fetch(input, { ...init, redirect: 'manual' });
    if (response.status >= 300 && response.status < 400) {
     void response.body?.cancel().catch(() => {});
     throw new Error('ORS redirects are not followed.');
    }
    return response;
   },
   loadSecret: async () => { if (!env.ORS_KEY) throw new Error('Missing binding'); return env.ORS_KEY.get(); },
  });
 }
 async fetch(request: Request): Promise<Response> {
  // These headers and the IP value come only from the enclosing Worker binding,
  // not from caller-supplied forwarding headers. This object has no public URL.
  const origin = request.headers.get('Origin');
  if (stage(this.env) === 'closed') return fail(503,'Routing is temporarily paused.',origin);
  const body = await request.text();
  if (stage(this.env) === 'canary') {
   let input;
   try { input = JSON.parse(body); } catch { return fail(400,'Invalid JSON.',origin); }
   if (JSON.stringify(input?.settings) !== CANARY_SETTINGS ||
       typeof input?.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(input.requestId)) {
    return fail(403,'Release check only.',origin);
   }
   // Claim before any secret lookup or outbound request. Never reset on failure.
   const claim = this.state.storage.sql.exec(
    "INSERT OR IGNORE INTO routing_quota (id,value) VALUES ('release-check-v1','used') RETURNING id",
   ).toArray();
   if (!claim.length) return fail(503,'Release check already used.',origin);
  }
  const result = await this.handler({ version:'2.0', rawPath:'/api/loop',
   headers:{origin:origin??undefined,'content-type':'application/json'},
   requestContext:{http:{method:'POST',sourceIp:request.headers.get('CF-Connecting-IP')??undefined}},
   body }, {getRemainingTimeInMillis:() => 21000});
  return new Response(result.body,{ status:result.statusCode, headers:{...result.headers,...CORS} });
 }
 async alarm() {
  const storage=this.state.storage, now=Date.now();
  storage.sql.exec('DELETE FROM routing_quota WHERE expires_at <= ?',now);
  const next=storage.sql.exec<{ next: number | null }>('SELECT MIN(expires_at) AS next FROM routing_quota').toArray()[0]?.next;
  if (typeof next === 'number') await storage.setAlarm(Math.max(next,now+1000));
 }
}
async function readBounded(request: Request): Promise<string> {
 const reader=request.body?.getReader();
 if(!reader)throw new TypeError('Missing body');
 const decoder=new TextDecoder('utf-8',{fatal:true});
 let count=0, body='';
 try {
  while(true){
   const {done,value}=await reader.read();
   if(done)break;
   count+=value.byteLength;
   if(count>BODY_LIMIT)throw new RangeError('Body limit');
   body+=decoder.decode(value,{stream:true});
  }
  return body+decoder.decode();
 } finally { void reader.cancel().catch(()=>{}); }
}
export default {
 async fetch(request: Request, env: Env): Promise<Response> {
  const url=new URL(request.url), origin=request.headers.get('Origin');
  if(origin && origin!==ALLOWED_ORIGIN)return fail(403,'Origin not allowed.');
  if(url.search)return fail(400,'Query parameters are not supported.',origin);
  if(url.pathname==='/api/health'&&request.method==='GET')return reply(200,{ok:true,provider:'openrouteservice',secret:'not-checked',routing:stage(env)},origin);
  if(url.pathname!=='/api/loop'||!['POST','OPTIONS'].includes(request.method))return fail(404,'Unknown endpoint.',origin);
  if(origin!==ALLOWED_ORIGIN)return fail(403,'Origin not allowed.');
  if(request.method==='OPTIONS')return reply(204,null,origin);
  if(stage(env)==='closed'){
   // A rollback should show the paused message in the existing client. Echo
   // only a bounded, valid request ID and never forward to the quota object.
   let id = '';
   try {
    const input = JSON.parse(await readBounded(request));
    if(typeof input?.requestId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(input.requestId)) id = input.requestId;
   } catch { /* Malformed or oversized requests stay paused. */ }
   return fail(503,'Routing is temporarily paused.',origin,id);
  }
  if(request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()!=='application/json')return fail(415,'Send JSON.',origin);
  const ip=request.headers.get('CF-Connecting-IP');
  if(!ip)return fail(503,'Routing client could not be verified.',origin);
  let body:string;
  try { if(Number(request.headers.get('Content-Length'))>BODY_LIMIT)throw new RangeError(); body=await readBounded(request); }
  catch(e) { return e instanceof RangeError?fail(413,'Request is too large.',origin):fail(400,'Invalid JSON.',origin); }
  try {
   const stub=env.ROUTING_COORDINATOR.get(env.ROUTING_COORDINATOR.idFromName('great-circle-routing-v1'));
   return await stub.fetch(new Request('https://routing.internal/api/loop',{method:'POST',headers:{ Origin:origin,'CF-Connecting-IP':ip },body}));
  } catch { return fail(503,'Routing service is unavailable.',origin); }
 },
};
