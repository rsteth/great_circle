import L from 'leaflet';
import { pointOnCircle, circleRadius, bearingTo } from '../src/circle';
import { trackLength } from '../src/routing/geo';
import { exampleSettings } from '../src/selection';
import type { Route, Settings } from '../src/routing/types';
export const scenarios = [
 ['landing','Landing','screens'],
 ['appearance','Appearance','components'], ['number','Numeric input','components'], ['radius','Radius editor','components'], ['disabled','Disabled radius','components'],
 ['planner','Empty planner','screens'], ['route','Route and metrics','screens'], ['larger','Larger-loop warning','screens'], ['error','Service error','screens'], ['loading','Generation and cancellation','patterns'],
 ['no-loop','No eligible loop','screens'], ['shape-tolerance','Circle fit unavailable','screens'], ['search-stopped','Search budget stopped','screens'], ['planning-stopped','Planning budget stopped','screens'], ['map-error','Map service error','screens'], ['map-download','Map download stopped','screens'],
 ['settings','Mobile route settings','patterns'], ['coordinates','Coordinate validation','patterns'], ['map','Map handles and layers','patterns'],
 ['search','Place results','patterns'], ['search-empty','No places found','patterns'], ['search-error','Search service error','patterns'], ['search-loading','Pending search and cancellation','patterns'],
] as const;
export const errorStates: Record<string, {status:string;message:string;response:string}> = {
 error:{status:'Routing unavailable.',message:'Offline fixture: routing service unavailable. Try later.',response:'unavailable'},
 'no-loop':{status:'No loop found.',message:'Offline fixture: no routable loop meets this selection. Move the circle or change preferences.',response:'unroutable'},
 'shape-tolerance':{status:'Circle fit unavailable.',message:'Offline fixture: route shape is outside the selected tolerance.',response:'shape-tolerance'},
 'search-stopped':{status:'Search stopped.',message:'Offline fixture: search stopped at its bounded search limit. Try a smaller circle.',response:'unroutable'},
 'planning-stopped':{status:'Planning stopped.',message:'Offline fixture: planning exhausted its time or data budget.',response:'unavailable'},
 'map-error':{status:'Map service error.',message:'Offline fixture: map service rejected the request. Respect provider backoff.',response:'unavailable'},
 'map-download':{status:'Map download stopped.',message:'Offline fixture: road download stopped before enough data arrived.',response:'unavailable'},
};
export function fixtureRoute(settings: Settings = exampleSettings(), larger = false): Route {
 const radius = circleRadius(settings) * (larger ? 1.4 : 1);
 const points = Array.from({length:65}, (_,i) => pointOnCircle(settings.center,radius,bearingTo(settings.center,settings.start)+i*360/64)); points[64]={...points[0]};
 const lengthM=trackLength(points), targetM=settings.targetKm*1000;
 return { points,lengthM,error:Math.abs(lengthM-targetM)/targetM,roundness:.98,repeated:0,unknownSurface:0,snapM:40,circleCenter:settings.center,circleRadiusM:radius,candidates:4,notes:['Synthetic workbench geometry. Not a live provider route; do not navigate.'],radialDeviation:{minM:radius,maxM:radius,meanAbsoluteM:Math.abs(radius-circleRadius(settings))},...(larger?{distanceNotice:{targetM,excessM:lengthM-targetM,tolerance:settings.tolerance}}:{}) };
}
/** Only imported by the workbench entry. No production requests, storage or provider configuration changed. */
export function installOfflineFixtures(scenario:string) {
 const svg='<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#e6e4dd"/><path d="M0 0H256V256H0Z M128 0V256 M0 128H256" fill="none" stroke="#c6c4bd"/><text x="12" y="24" fill="#555" font-size="12">OFFLINE FIXTURE · NOT A MAP</text></svg>';
 L.TileLayer.prototype.getTileUrl = () => 'data:image/svg+xml,'+encodeURIComponent(svg);
 window.fetch = async (input, init) => {
  const url=String(input instanceof Request ? input.url : input);
  const signal=init?.signal;
  signal?.throwIfAborted();
  if(scenario==='search-loading' || scenario==='loading') await new Promise<void>((_,reject)=>signal?.addEventListener('abort',()=>reject(new DOMException('Cancelled','AbortError')),{once:true}));
  if(url.includes('/api/loop')) {
   const request=JSON.parse(String(init?.body));
   const data=errorStates[scenario]?{status:errorStates[scenario].response,requestId:request.requestId,message:errorStates[scenario].message,requests:0}:{status:'ok',requestId:request.requestId,route:fixtureRoute(request.settings,scenario==='larger'),score:{},requests:0,providerRequests:0};
   return Response.json(data);
  }
  if(url.includes('photon') || url.includes('search')) return Response.json({features:scenario==='search-empty'?[]:[{geometry:{type:'Point',coordinates:[-123.133,49.299]},properties:{name:'Fixture Park',city:'Vancouver',country:'Canada'}}]},{status:scenario==='search-error'?503:200});
  throw new Error('Workbench blocked a non-fixture network request.');
 };
}
