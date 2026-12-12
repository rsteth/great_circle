import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { ROUTING, verifyPagesRouting, verifyRouting } from './check-pages-routing.mjs';

// Use the pinned Miniflare runtime supplied by the caller. No requests reach ORS.
const runtime=process.env.MINIFLARE_MODULE;
if (!runtime) throw new Error('Set MINIFLARE_MODULE to the installed Miniflare entry point.');
const { Miniflare }=await import(pathToFileURL(runtime).href);
const fixture=JSON.parse(await readFile(new URL('../tests/data/ors-la-intersection-2026-10-29.json',import.meta.url),'utf8'));
const ORIGIN='https://stethem.com', ENDPOINT='http://great-circle.test/api/loop';
let upstream=0;
const artifact=await readFile('infra/cloudflare/.build/worker.mjs','utf8');
const shim=`
import worker, {RoutingCoordinator as RuntimeCoordinator} from './worker.mjs';
export default worker;
export class RoutingCoordinator extends RuntimeCoordinator {
 constructor(state, env) { super(state, {...env, ORS_KEY:{get:async()=> 'test-only-demo-secret'}}); }
}
`;
function runtimeFor(enabled, respondWithRedirect=false){
 const name='great-circle-routing-test';
 return new Miniflare({host:'127.0.0.1',port:0,cf:false,enableDevRegistry:false,workers:[{
  config:{name,compatibilityDate:'2026-11-19',compatibilityFlags:['nodejs_compat'],
   manifest:{mainModule:'shim.mjs',modules:{'shim.mjs':{type:'esm',contents:shim},'worker.mjs':{type:'esm',contents:artifact}}},
   exports:{RoutingCoordinator:{type:'durable-object',storage:'sqlite'}},
   env:{ROUTING_ENABLED:{type:'json',value:String(enabled)},ROUTING_COORDINATOR:{type:'durable-object',worker:name,exportName:'RoutingCoordinator'}},
  },
  dev:{unsafeRegisterWorker:false,outboundService:{type:'fetcher',handler:async request=>{
   assert.equal(request.url,'https://api.heigit.org/openrouteservice/v2/directions/cycling-regular/geojson');
   assert.equal(request.headers.get('Authorization'),'test-only-demo-secret');
   if(respondWithRedirect){upstream++;return new Response(null,{status:302,headers:{Location:'https://off-domain.example/'}});}
   const row=fixture.responses[upstream++]; assert(row,'Unexpected ORS request');
   return Response.json(row.body,{status:row.httpStatus??200});
  }}},
 }]});
}
const post=(mf,extra={},body=JSON.stringify({settings:{...fixture.settings,tolerance:.173},requestId:'offline-cloudflare'}))=>
 mf.dispatchFetch(ENDPOINT,{method:'POST',headers:{Origin:ORIGIN,'Content-Type':'application/json','CF-Connecting-IP':'192.0.2.10',...extra},body});
const localProbe=mf=>(url,init)=>mf.dispatchFetch(
  'http://great-circle.test'+new URL(url).pathname,
  {...init,headers:{...init.headers,'CF-Connecting-IP':'192.0.2.10'}},
);
const closed=runtimeFor(false);
try {
 assert.equal((await closed.dispatchFetch('http://great-circle.test/api/health')).status,200);
 await verifyRouting(ROUTING,'closed',localProbe(closed));
 if(process.argv.includes('--pages')){
  const {checkPages}=await import('./check-cloudflare-browser.mjs');
  await checkPages(localProbe(closed),true);
 }
 const paused=await post(closed);
 assert.equal(paused.status,503);
 assert.equal((await paused.json()).providerRequests,0);
 await assert.rejects(verifyPagesRouting(ROUTING,localProbe(closed)),/not open/);
 assert.equal(upstream,0);
}finally{await closed.dispose();}
if(process.argv.includes('--pages')) {
 const {checkPages}=await import('./check-cloudflare-browser.mjs');
 const pages=runtimeFor('canary');
 try {
  await checkPages(localProbe(pages));
  assert.equal(upstream,2);
  console.log('Offline browser check used local Worker and recorded ORS responses only.');
 } finally {await pages.dispose();}
 upstream=0;
}
const canary=runtimeFor('canary');
try {
 await verifyRouting(ROUTING,'canary',localProbe(canary));
 await assert.rejects(verifyPagesRouting(ROUTING,localProbe(canary)),/not open/);
 assert.equal((await post(canary)).status,403);
 assert.equal(upstream,0);
 const exact=JSON.stringify({settings:fixture.settings,requestId:'offline-release'});
 const [first,second]=await Promise.all([post(canary,{},exact),post(canary,{},exact)]);
 assert.deepEqual([first.status,second.status].sort(),[200,503]);
 assert.equal((await post(canary,{},exact)).status,503);
 assert.equal(upstream,2);
 console.log('Workerd: one exact public fixture admitted, duplicate and off-fixture requests blocked, two offline responses total.');
}finally{await canary.dispose();}
upstream=0;
const mf=runtimeFor(true);
try {
 await verifyPagesRouting(ROUTING,localProbe(mf));
 assert.equal(upstream,0);
 const preflight=await mf.dispatchFetch(ENDPOINT,{method:'OPTIONS',headers:{Origin:ORIGIN}});
 assert.equal(preflight.status,204);
 assert.equal(preflight.headers.get('Access-Control-Allow-Origin'),ORIGIN);
 assert.equal((await post(mf,{Origin:'https://elsewhere.example'})).status,403);
 assert.equal((await post(mf,{},' '.repeat(16385))).status,413);
 const malformed=await post(mf,{},'{');
 assert.equal(malformed.status,400);
 assert.equal(upstream,0);
 const good=await post(mf);
 const result=await good.json();
 assert.equal(good.status,200,JSON.stringify({status:result.status,message:result.message, upstream, requests:result.requests, providerRequests:result.providerRequests}));
 assert.equal(result.status,'ok');
 assert.equal(result.providerRequests,2);
 assert(result.route.points.length>100);
 assert.equal(result.route.distanceNotice?.tolerance,.173);
 assert.equal(upstream,2);
 assert.equal(good.headers.get('Cache-Control'),'no-store');
 assert.equal(good.headers.get('Access-Control-Allow-Origin'),ORIGIN);
 console.log('Workerd: real SQLite Durable Object, mock secret lookup, generated closed loop from two offline provider responses; origin, size, pause, and invalid requests verified.');
}finally{await mf.dispose();}

const beforeRedirect=upstream;
const redirect=runtimeFor(true,true);
try {
 const res=await post(redirect);
 assert.equal(res.status,503);
 assert.equal(upstream,beforeRedirect+1,'Must not forward ORS authorization to a redirect destination.');
 console.log('Workerd: ORS redirects fail without another outgoing request.');
}finally{await redirect.dispose();}
