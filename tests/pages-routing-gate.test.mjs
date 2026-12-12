import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { ROUTING, verifyPagesRouting, verifyRouting } from '../scripts/check-pages-routing.mjs';
const ORIGIN = 'https://stethem.com';
const cors = { 'access-control-allow-origin': ORIGIN, 'access-control-allow-headers':'Content-Type',
  'access-control-allow-methods':'POST, OPTIONS', 'cache-control':'no-store' };

function fake({routing='open', health=200, preflight=204, post=400, headers=cors, count=0, permissive=false}={}) {
  const seen=[];
  return [seen, async (url, init) => {
    seen.push([String(url), init.method ?? 'GET', init.redirect]);
    if (init.headers.Origin !== ORIGIN) return new Response(null,{status:403,headers:permissive?cors:{}});
    if (init.method === 'OPTIONS') return new Response(null,{status:preflight,headers});
    if (init.method === 'POST') {
      assert.equal(init.body,'{');
      const body = routing === 'closed' ? {status:'unavailable',message:'Routing is temporarily paused.'} : {status:'invalid-request'};
      return Response.json({...body,requests:0,providerRequests:count},{status:post,headers});
    }
    return Response.json({ok:true,routing,provider:'openrouteservice',secret:'not-checked'},{status:health,headers:cors});
  }];
}
test('refuses untrusted workers before any request', async () => {
  const [seen, f]=fake();
  await assert.rejects(verifyPagesRouting('https://great-circle-routing.not-ours.workers.dev/api/loop',f),/verified Great Circle/);
  assert.equal(seen.length,0);
});
test('qualifies enabled routing without provider spend', async () => {
  const [seen,f]=fake();
  await verifyPagesRouting(ROUTING,f);
  assert.deepEqual(seen.map(([,method,redirect])=>[method,redirect]),[['GET','error'],['OPTIONS','error'],['OPTIONS','error'],['POST','error']]);
});
test('closed and canary are independently testable but cannot qualify Pages', async () => {
  for (const routing of ['closed','canary']) {
    const [,f]=fake({routing,post:routing==='closed'?503:400});
    await verifyRouting(ROUTING,routing,f);
    await assert.rejects(verifyPagesRouting(ROUTING,f),/not open/);
  }
});
test('cannot publish when paused, CORS fails or provider was used', async () => {
  for (const [options,re] of [[{post:503},/not open/],[{headers:{}},/CORS/],[{count:1},/zero-provider/],[{health:503},/Health/],[{permissive:true},/cross-origin/]]) {
    const [, f]=fake(options);
    await assert.rejects(verifyPagesRouting(ROUTING,f),re);
  }
});
