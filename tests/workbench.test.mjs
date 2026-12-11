import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { chromium } from 'playwright';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path,root),'utf8');
const manifest = JSON.parse(read('design/collection.json'));
const declared = JSON.parse(read('design/tokens.json'));
const style = read('src/style.css');
const get = selector => {
  const block = style.split(selector + ' {\n')[1].split('}')[0];
  return Object.fromEntries(Array.from(block.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g),m=>[m[1],m[2].trim()]));
};
test('two Foundation modes exactly reflect authored CSS; production accessibility palettes remain', () => {
  const light = get(':root'), dark = {...light,...get(':root[data-theme=dark]')};
  assert.deepEqual(declared.modes.map(m=>m.id),['light','dark']);
  for (const [mode,css] of [[declared.modes[0],light],[declared.modes[1],dark]]) {
    assert.deepEqual(new Set(Object.keys(css)),new Set(Object.keys(declared.aliases)));
    for (const [key,token] of Object.entries(declared.aliases)) assert.equal(mode.tokens[token].value, mode.tokens[token].type === 'number' ? Number(css[key]) : css[key], key);
  }
  for(const palette of ['red-green','blue-yellow','high-contrast']) {
    assert(style.includes(':root[data-palette='+palette+']'));
    assert(style.includes(':root[data-theme=dark][data-palette='+palette+']'));
  }
  assert(!JSON.stringify(declared).includes('#435f4b'));
});
test('Foundation scales are used by the app and the flat favicon uses the light palette', () => {
  for (const [alias, path] of Object.entries(declared.aliases)) {
    if (/^(spacing|control|type|radius|stroke|focus|motion|layout)\./.test(path)) {
      assert(style.includes('var(' + alias + ')'), path + ' is unused');
    }
  }
  const icon = read('public/circle.svg');
  const tokens = declared.modes[0].tokens;
  for (const token of ['color.background', 'color.accent', 'color.start']) assert(icon.includes(tokens[token].value));
  assert(!/gradient|filter|<style/i.test(icon));
  for (const page of ['index.html', 'plan/index.html']) assert.match(read(page), /rel="icon"[^>]*circle\.svg/);
});
test('redesigned workbench variants render without external requests', {timeout:180000}, async () => {
  const server=await createServer({root:fileURLToPath(root),mode:'workbench',server:{host:'127.0.0.1',port:0,strictPort:true}});
  await server.listen();
  const origin='http://127.0.0.1:'+server.httpServer.address().port;
  try {
    const chrome = process.env.CHROMIUM_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    const browser=await chromium.launch({executablePath:chrome,headless:true,args:['--disable-gpu']});
    try {
      for(const viewport of [{width:1440,height:950},{width:390,height:844}]){
        const ctx=await browser.newContext({viewport,serviceWorkers:'block'});
        const attempted=[];
        await ctx.route('**/*',route=>{
          if(new URL(route.request().url()).origin===origin)return route.continue();
          attempted.push(route.request().url());return route.abort();
        });
        const page=await ctx.newPage(), errors=[];
        page.on('pageerror',e=>errors.push(e.message));
        for(const theme of ['light','dark'])for(const {id} of manifest.fixtures){
          const label=id+'/'+theme+'/'+viewport.width;
          await page.goto(origin+'/workbench/?fixture='+id+'&workbenchTheme='+theme);
          await page.waitForFunction(()=>document.documentElement.dataset.workbenchReady==='true',undefined,{timeout:6500});
          assert.equal(await page.locator('html').getAttribute('data-theme'),theme,label);
          assert.equal(await page.locator('html').evaluate(e=>getComputedStyle(e).getPropertyValue('--accent').trim()),theme==='light'?'#4a2bd6':'#d4ff3d',label);
          if(id==='landing') {
            assert(await page.getByRole('link',{name:'Draw your circle'}).first().isVisible(),label);
            await page.getByRole('link',{name:'Draw your circle'}).first().click();
            await page.waitForURL(/fixture=planner/);
            await page.waitForFunction(()=>document.documentElement.dataset.workbenchReady==='true');
          }
          if(id==='appearance') {
            assert(await page.getByRole('dialog',{name:'Accessibility'}).isVisible(),label);
            await page.locator('input[value="red-green"]').check();
            assert.equal(await page.locator('html').getAttribute('data-palette'),'red-green',label);
            await page.getByRole('button',{name:'Close accessibility'}).click();
          }
          if(id==='coordinates') assert(await page.getByRole('alert').first().isVisible(),label);
          if(id==='loading') assert(await page.getByRole('button',{name:'Cancel generation',exact:true}).isVisible(),label);
          if(id==='search') await page.getByRole('button',{name:/Fixture Park/}).waitFor();
          assert.deepEqual(errors,[],label);
        }
        assert.deepEqual(attempted,[]);
        await ctx.close();
      }
      const parent=await browser.newPage();
      const frameErrors=[]; parent.on('pageerror',error=>frameErrors.push(error.message));
      await parent.goto(origin+'/');
      await parent.setContent('<!doctype html><title>Workbench sandbox harness</title>');
      await parent.evaluate(url => {
        const f=document.createElement('iframe'); f.sandbox.add('allow-scripts'); f.width='900'; f.height='800';
        const calls=[];
        window.addEventListener('message',event=>{
          if(event.source!==f.contentWindow)return;
          if(event.data?.type==='workbench:theme-ready'){
            f.contentWindow.postMessage({type:'workbench:set-theme',theme:'dark',requestId:'test-theme'},'*');
          }
          if(event.data?.type==='workbench:theme-applied') {
            calls.push(event.data);document.body.dataset.themeReceipt=JSON.stringify(calls.at(-1));
          }
        });
        f.src=url;document.body.append(f);
      },origin+'/workbench/?fixture=search&workbenchTheme=light');
      await parent.waitForFunction(()=>document.body.dataset.themeReceipt?.includes('test-theme'),undefined,{timeout:10000});
      const frame=parent.frameLocator('iframe');
      assert.equal(await frame.locator('html').getAttribute('data-theme'),'dark');
      try { await frame.getByRole('button',{name:/Fixture Park/}).waitFor({timeout:3500}); }
      catch (error) { throw new Error(JSON.stringify({visible:(await frame.locator('body').innerText()).slice(0,1900),frameErrors,query:await frame.getByRole('searchbox').inputValue()}),{cause:error}); }
      await parent.close();
    } finally {await browser.close();}
  } finally {await server.close();}
});
