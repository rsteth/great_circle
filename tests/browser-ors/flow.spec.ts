import { readFileSync } from 'node:fs';
const fixture = JSON.parse(readFileSync(new URL('../data/ors-la-intersection-2026-10-29.json', import.meta.url), 'utf8'));
import { test, expect, type Page } from '@playwright/test';
import { createLoopPlanner } from '../../server/loop';
import { pointOnCircle, bearingTo } from '../../src/circle';
import { trackLength } from '../../src/routing/geo';
import type { LoopRequest } from '../../src/loop/types';
const edit=(page:Page)=>page.getByRole('button',{name:'Edit circle radius',exact:true});
const input=(page:Page)=>page.getByRole('spinbutton',{name:'Circle radius (km)',exact:true});
const radius=(page:Page)=>page.getByRole('slider',{name:'Circle radius',exact:true});
async function accepted(body:LoopRequest){return createLoopPlanner({route:async()=>{
 const {settings:s}=body,r=s.circleRadiusM!,a=bearingTo(s.center,s.start),points=Array.from({length:65},(_,i)=>pointOnCircle(s.center,r,a+i*360/64));points[64]={...points[0]};
 return{points,distanceM:trackLength(points),waypoints:Array.from({length:9},(_,i)=>i*8),surface:[[0,64,3]]};
}})(body,new AbortController().signal);}
test.beforeEach(async({page})=>{await page.route('**/*',async route=>{
 const u=new URL(route.request().url());if(u.hostname==='127.0.0.1')return route.continue();
 if(u.hostname==='tile.openstreetmap.org')return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#26262a"/><text fill="#777" x="8" y="20">Offline fixture map</text></svg>'});
 return route.abort();});});
test('ordered prepared-route contract, licensed native GPX, controls and drawer',async({page},info)=>{
 let calls=0;await page.route('**/api/loop',async route=>{calls++;return route.fulfill({json:await accepted(route.request().postDataJSON())});});await page.goto('/plan/');
 if(info.project.name==='phone'){const action=(await page.getByRole('button',{name:'Generate loop',exact:true}).boundingBox())!,scale=(await page.getByRole('slider',{name:'Route variation',exact:true}).boundingBox())!;expect(action.y+action.height).toBeLessThan(scale.y);await page.getByRole('button',{name:'Settings',exact:true}).click();await expect(page.getByRole('dialog')).toBeVisible();await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).not.toBeVisible();}
 else{expect((await page.getByRole('button',{name:'Generate loop',exact:true}).boundingBox())!.y).toBeLessThan((await edit(page).boundingBox())!.y);}
 await page.getByRole('button',{name:'Generate loop',exact:true}).click();await expect(page.getByRole('status',{name:'Route status',exact:true})).toContainText('Loop found.');expect(calls).toBe(1);
 const dl=page.waitForEvent('download');await page.getByRole('button',{name:'Download GPX',exact:true}).click();const download=await dl;const stream=await download.createReadStream();let xml='';for await(const chunk of stream!)xml+=chunk.toString();expect(xml).toContain('CC BY-SA 4.0');expect(xml.match(/<trkpt /g)).toHaveLength(65);
 await expect(page.getByRole('link',{name:'Routing © openrouteservice.org by HeiGIT',exact:true})).toBeVisible();await page.screenshot({path:`/tmp/great-circle-ors-${info.project.name}.png`,fullPage:true});
});
test('explicit Done and Cancel, invalid/empty drafts recover on center/size drag, no accidental Generate',async({page})=>{
 let calls=0;await page.route('**/api/loop',r=>{calls++;return r.abort();});await page.goto('/plan/');await edit(page).click();await expect(input(page)).toHaveAttribute('enterkeyhint','done');await input(page).fill('1.25');await page.getByRole('button',{name:'Done editing radius'}).click();await expect(edit(page)).toContainText('1.25');
 await edit(page).click();await input(page).fill('');await page.getByRole('button',{name:'Done editing radius'}).click();await expect(input(page)).toHaveAttribute('aria-invalid','true');await page.getByRole('button',{name:'Cancel radius edit'}).click();await expect(edit(page)).toContainText('1.25');
 await edit(page).click();await input(page).fill('1.5');await page.getByRole('button',{name:'Generate loop',exact:true}).click();expect(calls).toBe(0);await expect(edit(page)).toContainText('1.50');
 await edit(page).click();await input(page).fill('');const center=page.getByRole('button',{name:'Move circle',exact:true}),b=(await center.boundingBox())!;await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2+15,b.y+b.height/2+12,{steps:4});await page.mouse.up();await expect(edit(page)).toContainText('1.50');await expect(radius(page)).toHaveAttribute('aria-valuenow','1500');
 await edit(page).click();await input(page).fill('0.6');await page.getByRole('button',{name:'Done editing radius'}).click();await page.getByRole('button',{name:'Fit circle',exact:true}).click();await edit(page).click();await input(page).fill('');const sb=(await radius(page).boundingBox())!;await page.mouse.move(sb.x+sb.width/2,sb.y+sb.height/2);await page.mouse.down();await page.mouse.move(sb.x+sb.width/2+15,sb.y+sb.height/2+15,{steps:4});await page.mouse.up();await expect(edit(page)).toBeVisible();expect(await edit(page).innerText()).toMatch(/0\.\d{2}/);expect(Number(await radius(page).getAttribute('aria-valuenow'))).toBeGreaterThan(600);expect(calls).toBe(0);
});
test('unavailable, quota, unroutable and shape errors stay distinct; no partial route or GPX',async({page})=>{
 let n=0;const cases=[['unavailable','Routing service unavailable (HTTP 502). Try later.'],['unavailable','Routing quota exceeded.'],['unroutable','No cycling route connects these circle waypoints.'],['shape-tolerance','Roads connect, but the route is too far from this circle.']];
 await page.route('**/api/loop',r=>{const [status,message]=cases[n++],body=r.request().postDataJSON();return r.fulfill({json:{requestId:body.requestId,status,message,requests:1,providerRequests:1,retryAfterSeconds:status==='unavailable'?30:undefined}});});await page.goto('/plan/');
 for(const[,message]of cases){await page.getByRole('button',{name:'Generate loop',exact:true}).click();await expect(page.getByRole('alert')).toContainText(message);await expect(page.getByRole('button',{name:'Download GPX',exact:true})).toHaveCount(0);}expect(n).toBe(4);
});
test('cancelled delayed result cannot overwrite the next generation; stale IDs and network failure are actionable',async({page})=>{
 let release!:()=>void,n=0;const gate=new Promise<void>(r=>release=r);await page.route('**/api/loop',async r=>{const body=r.request().postDataJSON();if(++n===1){await gate;try{await r.fulfill({json:await accepted(body)});}catch{}return;}if(n===2)return r.fulfill({json:await accepted(body)});if(n===3)return r.fulfill({json:{requestId:'stale',status:'unavailable',message:'stale',requests:0}});return r.abort();});await page.goto('/plan/');
 await page.getByRole('button',{name:'Generate loop',exact:true}).click();await expect.poll(()=>n).toBe(1);await page.getByRole('button',{name:'Cancel generation',exact:true}).click();await expect(page.getByRole('status',{name:'Route status',exact:true})).toContainText('Cancelled.');await page.getByRole('button',{name:'Generate loop',exact:true}).click();await expect(page.getByRole('status',{name:'Route status',exact:true})).toContainText('Loop found.');release();await page.waitForTimeout(30);await expect(page.getByRole('status',{name:'Route status',exact:true})).toContainText('Loop found.');
 await page.getByRole('button',{name:'Generate loop',exact:true}).click();await expect(page.getByRole('alert')).toContainText('invalid or stale response');await page.getByRole('button',{name:'Generate loop',exact:true}).click();await expect(page.getByRole('alert')).toContainText('Routing unavailable.');expect(n).toBe(4);
});
test('narrow and landscape editor remains usable without horizontal overflow',async({page},info)=>{await page.goto('/plan/');for(const [width,height]of[[320,740],[390,844],[844,390],[1440,1100]]){await page.setViewportSize({width,height});await edit(page).click();await input(page).fill('10');await expect(page.getByRole('button',{name:'Done editing radius'})).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.getByRole('button',{name:'Done editing radius'}).click();await expect(edit(page)).toContainText('10.00');}await page.screenshot({path:`/tmp/great-circle-radius-done-${info.project.name}.png`,fullPage:true});});

test('touch editing and cancelled center drag keep a populated committed radius',async({page},info)=>{
 test.skip(info.project.name!=='phone','Touch-only');await page.goto('/plan/');await edit(page).tap();await input(page).fill('0.75');await page.getByRole('button',{name:'Done editing radius'}).tap();await expect(edit(page)).toContainText('0.75');await edit(page).tap();await input(page).fill('');
 const handle=page.getByRole('button',{name:'Move circle',exact:true}),b=(await handle.boundingBox())!,x=b.x+b.width/2,y=b.y+b.height/2,cdp=await page.context().newCDPSession(page);
 await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y,id:1}]});await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+20,y:y+15,id:1}]});await cdp.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});await expect(edit(page)).toContainText('0.75');await expect(radius(page)).toHaveAttribute('aria-valuenow','750');
 await edit(page).tap();await input(page).fill('0.8');await page.screenshot({path:'/tmp/great-circle-radius-edit-phone.png',fullPage:true});await input(page).evaluate(el=>(el as HTMLInputElement).blur());await expect(edit(page)).toContainText('0.80');
});

test('actual loopback backend through Vite proxy fails gracefully without any configured key or provider send',async({page})=>{
 await page.goto('/plan/');expect(await page.evaluate(async()=>await(await fetch('/api/health')).json())).toEqual({ok:true,configured:false,provider:'openrouteservice'});
 await page.getByRole('button',{name:'Generate loop',exact:true}).click();await expect(page.getByRole('alert')).toContainText('Routing service is not configured.');expect(await page.evaluate(()=>performance.getEntriesByName('great-circle-generation').map(e=>(e as PerformanceMeasure).detail).at(-1).providerRequests)).toBe(0);await expect(page.getByRole('button',{name:'Download GPX',exact:true})).toHaveCount(0);
});

test('actual saved LA geometry displays as an explicitly larger loop with unchanged guide and exact GPX',async({page},info)=>{
 await page.addInitScript(settings=>localStorage.setItem('great-circle.selection.v1',JSON.stringify({version:1,settings})),fixture.settings);
 const clientResponses=fixture.responses.map((r: { body: { features: { geometry: { coordinates: number[][] }; properties: { summary: { distance: number }; way_points: number[]; extras: { surface: { values: [number,number,number][] } } } }[] } })=>{const f=r.body.features[0];return{points:f.geometry.coordinates.map(([lon,lat])=>({lat,lon})),distanceM:f.properties.summary.distance,waypoints:f.properties.way_points,surface:f.properties.extras.surface.values as [number,number,number][]};});let sends=0,returned:any;
 await page.route('**/api/loop',async route=>{const request=route.request().postDataJSON();returned=await createLoopPlanner({route:async()=>clientResponses[sends++]})({requestId:request.requestId,settings:request.settings},new AbortController().signal);return route.fulfill({json:returned});});await page.goto('/plan/');
 const guide=await radius(page).getAttribute('aria-valuenow');await page.getByRole('button',{name:'Generate loop',exact:true}).click();await expect(page.getByRole('status',{name:'Route status',exact:true})).toContainText('Larger loop found.');const warning=page.getByRole('status',{name:'Route distance warning',exact:true});await expect(warning).toContainText('13.48 km');await expect(warning).toContainText('4.05 km (+43.0%)');await expect(warning).toContainText('Outside your selected distance variation.');await expect(radius(page)).toHaveAttribute('aria-valuenow',guide!);await expect(page.locator('.target-ring')).toBeVisible();await expect(page.getByRole('alert')).toHaveCount(0);expect(sends).toBe(2);expect(returned.route.points).toHaveLength(432);
 const pending=page.waitForEvent('download');await page.getByRole('button',{name:'Download GPX',exact:true}).click();const download=await pending,stream=await download.createReadStream();let xml='';for await(const chunk of stream!)xml+=chunk.toString();const tracks=[...xml.matchAll(/<trkpt lat="([^"]+)" lon="([^"]+)"\/>/g)];expect(tracks).toHaveLength(432);tracks.forEach((p,i)=>{expect(p[1]).toBe(returned.route.points[i].lat.toFixed(7));expect(p[2]).toBe(returned.route.points[i].lon.toFixed(7));});expect(xml).toContain('outside selected distance variation');expect(xml).toContain('CC BY-SA 4.0');
 await page.screenshot({path:`/tmp/great-circle-ors-la-larger-${info.project.name}.png`,fullPage:true});await radius(page).press('ArrowUp');await expect(warning).toHaveCount(0);await expect(page.getByRole('button',{name:'Download again',exact:true})).toHaveCount(0);
});

test('location is disabled without reading geolocation, including keyboard attempts',async({page})=>{
 await page.addInitScript(()=>{Object.defineProperty(navigator,'geolocation',{configurable:true,get(){throw new Error('Device location must not be accessed');}});});
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.goto('/plan/');
 await expect(page.getByRole('button',{name:'Locate me (temporarily unavailable)',exact:true})).toBeDisabled();
 await page.getByRole('button',{name:'Locate me (temporarily unavailable)',exact:true}).dispatchEvent('click');
 await page.getByText('About routes', {exact:true}).click();await expect(page.locator('footer')).toContainText('does not access your device location');expect(errors).toEqual([]);
});

test('full-page generation modal blocks page/map, traps focus and restores after real completion',async({page},info)=>{
 let release!:()=>void;const waiting=new Promise<void>(resolve=>release=resolve);let calls=0;
 await page.route('**/api/loop',async r=>{calls++;const body=r.request().postDataJSON();await waiting;await r.fulfill({json:await accepted(body)});});await page.goto('/plan/');
 const generate=page.getByRole('button',{name:'Generate loop',exact:true});await generate.click();
 const modal=page.getByRole('dialog',{name:'Generating loop',exact:true}),cancel=page.getByRole('button',{name:'Cancel generation',exact:true});await expect(modal).toBeVisible();await expect(cancel).toBeFocused();
 await expect(page.locator('.app')).toHaveAttribute('aria-busy','true');await expect(page.locator('.app')).toHaveAttribute('inert','');
 const bounds=(await modal.boundingBox())!,viewport=page.viewportSize()!;expect(bounds.width).toBe(viewport.width);expect(bounds.height).toBe(viewport.height);
 await page.keyboard.press('Tab');await expect(cancel).toBeFocused();await page.keyboard.press('Shift+Tab');await expect(cancel).toBeFocused();
 const before=await page.locator('.target-ring').getAttribute('d');await page.mouse.click(5,5);await expect(modal).toBeVisible();expect(await page.locator('.target-ring').getAttribute('d')).toBe(before);
 await page.screenshot({path:`/tmp/great-circle-generating-${info.project.name}.png`,fullPage:false});
 for(const [width,height]of[[320,568],[844,390]]){await page.setViewportSize({width,height});const b=(await modal.boundingBox())!;expect(b.width).toBe(width);expect(b.height).toBe(height);await expect(cancel).toBeInViewport();expect(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);}
 release();
 await expect(modal).toHaveCount(0);await expect(generate).toBeFocused();await expect(page.getByRole('status',{name:'Route status',exact:true})).toContainText('Loop found.');await expect(page.locator('.app')).toHaveAttribute('aria-busy','false');expect(calls).toBe(1);
});

test('cancel, late completion and repeat generation preserve selection and ignore stale route',async({page},info)=>{
 let release!:()=>void;const pending=new Promise<void>(resolve=>release=resolve);let calls=0;
 await page.route('**/api/loop',async r=>{const body=r.request().postDataJSON();if(++calls===1)await pending;try{await r.fulfill({json:await accepted(body)});}catch{/* Browser may close the cancelled request. */}});
 await page.goto('/plan/');const before=await radius(page).getAttribute('aria-valuenow');await page.getByRole('button',{name:'Generate loop',exact:true}).click();await expect(page.getByRole('dialog',{name:'Generating loop'})).toBeVisible();
 await page.keyboard.press('Escape');await expect(page.getByRole('dialog',{name:'Generating loop'})).toHaveCount(0);await expect(page.getByRole('status',{name:'Route status',exact:true})).toContainText('server request may still finish');await expect(page.getByRole('button',{name:'Generate loop',exact:true})).toBeFocused();
 release();await expect(page.getByRole('button',{name:'Download GPX',exact:true})).toHaveCount(0);await expect(radius(page)).toHaveAttribute('aria-valuenow',before!);
 await page.getByRole('button',{name:'Generate loop',exact:true}).click();await expect(page.getByRole('status',{name:'Route status',exact:true})).toContainText('Loop found.');expect(calls).toBe(2);
 // Explicit touch/mouse Cancel has identical cleanup to Escape.
 await page.unroute('**/api/loop');await page.route('**/api/loop',()=>{});await page.getByRole('button',{name:'Generate loop',exact:true}).click();const cancel=page.getByRole('button',{name:'Cancel generation',exact:true});if(info.project.name==='phone')await cancel.tap();else await cancel.click();await expect(page.getByRole('dialog',{name:'Generating loop'})).toHaveCount(0);
});

test('service error and client timeout dismiss overlay and restore usable controls',async({page})=>{
 await page.route('**/api/loop',r=>r.fulfill({status:503,json:{requestId:r.request().postDataJSON().requestId,status:'unavailable',message:'Service temporarily unavailable.',requests:0,providerRequests:0}}));await page.goto('/plan/');
 await page.getByRole('button',{name:'Generate loop',exact:true}).click();await expect(page.getByRole('alert')).toContainText('Service temporarily unavailable.');await expect(page.getByRole('dialog',{name:'Generating loop'})).toHaveCount(0);await expect(page.getByRole('button',{name:'Generate loop',exact:true})).toBeFocused();
 await page.unroute('**/api/loop');await page.route('**/api/loop',()=>{});await page.clock.install();await page.getByRole('button',{name:'Generate loop',exact:true}).click();await expect(page.getByRole('dialog',{name:'Generating loop'})).toBeVisible();await page.clock.runFor(26000);
 await expect(page.getByRole('dialog',{name:'Generating loop'})).toHaveCount(0);await expect(page.getByRole('alert')).toContainText('Routing service took too long.');await expect(page.getByRole('button',{name:'Generate loop',exact:true})).toBeFocused();expect(await page.evaluate(()=>document.body.style.overflow)).toBe('');
});
