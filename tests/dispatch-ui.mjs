// Local-only Pages + mocked server day; never publish a synthetic identity or score.
import assert from 'node:assert/strict';
import {localPage} from './site-fixture.mjs';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {dirname,resolve,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {dailyInfo,dailyLevel,EXPERT_START} from '../daily.js';
const {chromium}=createRequire(import.meta.url)('playwright');
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml'};
const server=createServer(async(req,res)=>{try{
 const pathname=new URL(req.url,'http://localhost').pathname;assert(pathname.startsWith('/cratetrail/'));
 const file=resolve(root,pathname.slice(12)||'index.html');assert(file.startsWith(root+'/'));
 const bytes=await readFile(file);res.writeHead(200,{'Content-Type':types[extname(file)]||'application/octet-stream'});res.end(extname(file)==='.html'?localPage(bytes.toString('utf8'),origin):bytes);
}catch{res.writeHead(404);res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port, url=origin+'/cratetrail/';
let browser;const errors=[];const start=Date.parse(EXPERT_START+'T12:00:00Z'),receipt=dailyInfo(start),next=dailyInfo(start+86400000),arrow={U:'ArrowUp',D:'ArrowDown',L:'ArrowLeft',R:'ArrowRight'};
const click=(page,id)=>page.locator('#'+id).click();
const until=(page,id,text)=>page.waitForFunction(([id,text])=>document.getElementById(id).textContent.includes(text),[id,text]);
let writes=0;
try{
 browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
 const ctx=await browser.newContext({viewport:{width:320,height:640},isMobile:true,hasTouch:true,reducedMotion:'reduce'});
 const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(()=>{const Real=Date;class WrongClock extends Real{constructor(...a){super(...(a.length?a:[Date.parse('2034-12-31T23:00:00Z')]));}static now(){return Real.parse('2034-12-31T23:00:00Z');}}window.Date=WrongClock;});
 let response=receipt,hold,wasRequested;let called=new Promise(r=>wasRequested=r),wait=new Promise(r=>hold=r);
 await page.route(origin+'/api/**',async route=>{
  if(route.request().method()!=='GET') {writes++;return route.fulfill({status:503,body:'{}'});}
  if(new URL(route.request().url()).pathname!=='/api/daily')return route.fulfill({status:404,body:'{}'});
  wasRequested();await wait;return route.fulfill({contentType:'application/json',body:JSON.stringify(response)});
 });
 await page.goto(url);await called;await page.locator('#dispatch-dialog[open]').waitFor();
 assert.equal(await page.locator('#daily-date').count(),0);assert(await page.locator('#dispatch-play').isDisabled());assert(await page.locator('#dispatch-facts').isHidden());
 assert(!/2034/.test(await page.locator('#dispatch-dialog').innerText()));
 // A programmatic event must not bypass the date check.
 await page.locator('#dispatch-play').evaluate(b=>b.dispatchEvent(new MouseEvent('click')));
 assert.match(await page.locator('#level-title').innerText(),/First Push/);
 assert(await page.locator('#dispatch-dialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
 hold();await until(page,'dispatch-title',dailyLevel(receipt.date).title);await until(page,'dispatch-difficulty','Expert');
 await click(page,'dispatch-play');await until(page,'level-kicker',receipt.date);
 // Deliberate private practice must remain possible without posting a guest or a score.
 await click(page,'practice-only');await page.keyboard.press(arrow[dailyLevel(receipt.date).solution[0]]);
 assert.equal(await page.locator('#moves').innerText(),'1');
 // A resumed tab with a wildly wrong local clock may not reveal the next day until verified.
 called=new Promise(r=>wasRequested=r);wait=new Promise(r=>hold=r);
 await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await called;await click(page,'daily-btn');
 assert(await page.locator('#dispatch-play').isDisabled());assert(await page.locator('#dispatch-facts').isHidden());
 await click(page,'dispatch-later');response=next;hold();await until(page,'level-kicker','Daily practice');
 assert.equal(await page.locator('#moves').innerText(),'1');
 // Opening tomorrow's *verified* day does not reset the archived route.
 await click(page,'daily-btn');await until(page,'dispatch-title',dailyLevel(next.date).title);await click(page,'dispatch-later');
 await page.reload();await page.locator('#board .tile').first().waitFor();assert(await page.locator('#dispatch-dialog').isHidden());
 assert.equal(await page.locator('#moves').innerText(),'1');assert.match(await page.locator('#level-kicker').innerText(),new RegExp(receipt.date));
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 assert(await page.locator('#mobile-controls .dpad-key').first().evaluate(e=>e.offsetWidth>=44));
 assert.equal(writes,0);await ctx.close();
 const old=await browser.newContext({viewport:{width:1440,height:900}});const op=await old.newPage();op.on('pageerror',e=>errors.push(e.message));
 await op.route(origin+'/api/**',r=>r.fulfill({status:404,body:'{}'}));await op.goto(url);
 await until(op,'dispatch-copy','could not be confirmed');assert(await op.locator('#dispatch-play').isDisabled());assert(await op.locator('#dispatch-retry').isVisible());
 await op.keyboard.press('Escape');await click(op,'levels-btn');assert.equal(await op.locator('#level-grid button').count(),24);await click(op,'picker-next');assert.match(await op.locator('#picker-range').innerText(),/25–48/);
 assert(await op.locator('#desktop-controls .dpad').count());assert.deepEqual(errors,[]);console.log('Daily invite, old Worker refusal, invalid phone date, guarded play, authoritative day and rollover archive, no public writes, mobile controls, picker pages passed.');
}finally{await browser?.close();await new Promise(r=>server.close(r));}
