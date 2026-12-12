import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { ROUTING, verifyPagesRouting } from '../scripts/check-pages-routing.mjs';
const ORIGIN = 'https://stethem.com';
const cors = { 'access-control-allow-origin': ORIGIN };

function fake({health=200, preflight=204, post=400, headers=cors, count=0}={}) {
  const seen=[];
  return [seen, async (url, init) => {
    seen.push([String(url), init.method ?? 'GET', init.redirect]);
    assert.equal(init.headers.Origin, ORIGIN);
    if (init.method === 'OPTIONS') return new Response(null,{status:preflight,headers});
    if (init.method === 'POST') {
      assert.equal(init.body,'{');
      return Response.json({status:'invalid-request',requests:0,providerRequests:count},{status:post,headers});
    }
    return Response.json({ok:true},{status:health});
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
  assert.deepEqual(seen.map(([,method,redirect])=>[method,redirect]),[['GET','error'],['OPTIONS','error'],['POST','error']]);
});
test('cannot publish when paused, CORS fails or provider was used', async () => {
  for (const [options,re] of [[{post:503},/not open/],[{headers:{}},/CORS/],[{count:1},/zero-provider/],[{health:503},/health/]]) {
    const [, f]=fake(options);
    await assert.rejects(verifyPagesRouting(ROUTING,f),re);
  }
});
