import assert from 'node:assert/strict';
import {chromium} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {ROUTING,verifyRouting} from './check-pages-routing.mjs';
import {pathToFileURL} from 'node:url';

const HOME='https://stethem.com/great_circle/';
const fixture=JSON.parse(await readFile(new URL('../tests/data/ors-la-intersection-2026-10-29.json',import.meta.url),'utf8'));

// Supply the local Worker dispatcher for offline verification. The only live
// path requires the explicit CLI option below and an already capped Worker.
export async function checkPages(dispatch,paused=false) {
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH});
  try {
    const page=await browser.newPage({serviceWorkers:'block',acceptDownloads:true});
    let calls=0, result, blocked=0;
    const errors=[];
    page.on('pageerror',()=>errors.push('page error'));
    await page.addInitScript(settings=>localStorage.setItem('great-circle.selection.v1',JSON.stringify({version:1,settings})),fixture.settings);
    await page.route('**/*',async route=>{
      const req=route.request(), url=req.url();
      if(url.startsWith(HOME) && req.method()==='GET'){
        let file=url.slice(HOME.length);
        if(file===''||file==='plan/')file+='index.html';
        if(/^(?:(?:plan\/)?index\.html|circle\.svg|assets\/[\w.-]+)$/.test(file))
          return route.fulfill({path:'infra/cloudflare/.build/pages/'+file});
      }
      if(url.startsWith('https://tile.openstreetmap.org/'))
        return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"/>'});
      if(url===ROUTING && req.method()==='POST' && ++calls===1 &&
          JSON.stringify(req.postDataJSON().settings)===JSON.stringify(fixture.settings)){
        const response=await dispatch(ROUTING,{method:'POST',redirect:'error',signal:AbortSignal.timeout(24000),
          headers:{Origin:'https://stethem.com','Content-Type':'application/json'},body:req.postData()});
        result=await response.json();
        return route.fulfill({status:response.status,headers:{'Access-Control-Allow-Origin':response.headers.get('access-control-allow-origin')??''},json:result});
      }
      blocked++;
      return route.abort();
    });
    await page.goto(HOME);
    await page.getByRole('link',{name:'Draw your circle'}).first().click();
    await page.waitForURL(HOME+'plan/');
    await page.getByRole('button',{name:'Generate loop',exact:true}).click();
    const download=page.getByRole('button',{name:'Download GPX',exact:true});
    if(paused){
      const message=await page.getByRole('alert').innerText({timeout:6000});
      assert.match(message,/Routing is temporarily paused/);
      assert.equal(await download.count(),0);
      assert.equal(result.providerRequests,0);
      assert.equal(calls,1);
      console.log('Rollback browser check: paused message, no GPX, zero provider calls.');
      return;
    }
    await download.waitFor({state:'visible',timeout:27500});
    assert.equal(result?.status,'ok');
    assert.equal(calls,1);
    assert.equal(blocked,0);
    assert.equal(errors.length,0);
    assert([1,2].includes(result.providerRequests) && [1,2].includes(result.requests));
    const points=result.route.points;
    assert.deepEqual(points.at(-1),points[0]);
    const pending=page.waitForEvent('download');
    await download.click();
    const stream=await (await pending).createReadStream();
    let xml='';
    for await(const chunk of stream)xml+=chunk;
    const tracks=Array.from(xml.matchAll(/<trkpt lat="([^"]+)" lon="([^"]+)"\/>/g));
    assert.equal(tracks.length,points.length);
    assert(tracks.every((t,i)=>t[1]===points[i].lat.toFixed(7) && t[2]===points[i].lon.toFixed(7)));
    assert(xml.includes('CC BY-SA 4.0'));
    console.log(JSON.stringify({pages:'local build',entry:'landing to planner',loopPosts:calls,
      providerRequests:result.providerRequests,closed:true,gpxMatches:true,points:tracks.length,licensed:true}));
  } finally {await browser.close();}
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  assert.deepEqual(process.argv.slice(2),['--authorized-one-live-canary']);
  await verifyRouting(ROUTING,'canary');
  await checkPages(fetch);
}
