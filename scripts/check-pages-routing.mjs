import { pathToFileURL } from 'node:url';

export const ROUTING = 'https://great-circle-routing.robin-stethem.workers.dev/api/loop';
const ORIGIN = 'https://stethem.com';

export async function verifyPagesRouting(url, request = fetch) {
  if (url !== ROUTING) throw new Error('GREAT_CIRCLE_LOOP_URL must be the verified Great Circle Worker URL.');
  const headers = { Origin: ORIGIN };
  const common = { redirect: 'error', signal: AbortSignal.timeout(10_000) };
  const health = await request(new URL('/api/health', url), { ...common, headers });
  if (health.status !== 200 || (await health.json()).ok !== true) {
    throw new Error('Routing health is not ready. No Pages publish.');
  }
  const preflight = await request(url, { ...common, method: 'OPTIONS', headers });
  if (preflight.status !== 204 || preflight.headers.get('access-control-allow-origin') !== ORIGIN) {
    throw new Error('Cloudflare routing CORS is not ready. No Pages publish.');
  }
  // Deliberately malformed JSON: a correctly enabled Worker rejects it
  // before provider lookup, while the closed version returns its paused 503.
  const probe = await request(url, { ...common, method: 'POST', headers: {
    ...headers, 'Content-Type': 'application/json',
  }, body: '{' });
  if (probe.status !== 400 || probe.headers.get('access-control-allow-origin') !== ORIGIN) {
    throw new Error(`Cloudflare routing is not open (probe HTTP ${probe.status}). No Pages publish.`);
  }
  const result = await probe.json();
  if (result.status !== 'invalid-request' || result.requests !== 0 || result.providerRequests !== 0) {
    throw new Error('Cloudflare routing did not return the expected zero-provider receipt. No Pages publish.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await verifyPagesRouting(process.env.VITE_LOOP_URL);
  console.log('Worker open, exact-origin CORS verified, zero provider calls.');
}
