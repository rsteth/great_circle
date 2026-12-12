import { pathToFileURL } from 'node:url';

export const ROUTING = 'https://great-circle-routing.robin-stethem.workers.dev/api/loop';
const ORIGIN = 'https://stethem.com';

// No valid routing payload, even if a deployment changes during the probe.
export async function verifyRouting(url, expected, request = fetch) {
  if (url !== ROUTING) throw new Error('Use only the verified Great Circle Worker URL.');
  if (!['closed','canary','open'].includes(expected)) throw new Error('Choose an explicit routing stage.');
  const headers = { Origin: ORIGIN };
  const common = { redirect: 'error', signal: AbortSignal.timeout(15_000) };
  const cors = response => response.headers.get('access-control-allow-origin') === ORIGIN;
  const health = await request(new URL('/api/health', url), { ...common, headers });
  if (health.status !== 200 || !cors(health)) throw new Error(`Health check failed (HTTP ${health.status}).`);
  const status = await health.json();
  if (!status.ok || status.secret !== 'not-checked' || status.provider !== 'openrouteservice' || status.routing !== expected) {
    throw new Error(`Routing health is not ${expected}.`);
  }
  const preflight = await request(url, { ...common, method: 'OPTIONS', headers: {
    ...headers, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type',
  } });
  if (preflight.status !== 204 || !cors(preflight) ||
      !preflight.headers.get('access-control-allow-methods')?.split(/,\s*/).includes('POST') ||
      preflight.headers.get('access-control-allow-headers')?.toLowerCase() !== 'content-type') {
    throw new Error('Cloudflare routing CORS is not ready.');
  }
  const denied = await request(url, { ...common, method: 'OPTIONS', headers: {Origin:'https://elsewhere.invalid'} });
  if (denied.status !== 403 || denied.headers.has('access-control-allow-origin')) {
    throw new Error('Unexpected cross-origin access.');
  }
  const probe = await request(url, { ...common, method: 'POST', headers: {
    ...headers, 'Content-Type': 'application/json',
  }, body: '{' });
  const closed = expected === 'closed';
  if (probe.status !== (closed ? 503 : 400) || !cors(probe) || probe.headers.get('cache-control') !== 'no-store') {
    throw new Error(`Cloudflare routing is not ${expected} (probe HTTP ${probe.status}).`);
  }
  const result = await probe.json();
  if (result.status !== (closed ? 'unavailable' : 'invalid-request') ||
      (closed && result.message !== 'Routing is temporarily paused.') ||
      result.requests !== 0 || result.providerRequests !== 0) {
    throw new Error('Missing expected zero-provider receipt.');
  }
  return {routing:expected, health:200, preflight:204, denied:403, malformed:probe.status, providerRequests:0};
}
export const verifyPagesRouting = (url, request) => verifyRouting(url, 'open', request);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await verifyRouting(process.env.VITE_LOOP_URL, process.argv[2] ?? 'open')));
}
