// Three isolated browser profiles under the real Pages subpath; never talks to a deployed API.
import assert from 'node:assert/strict';
import { localPage } from './site-fixture.mjs';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {dirname,resolve,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {levels} from '../levels.js';
const {chromium}=createRequire(import.meta.url)('playwright');
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const server=createServer(async(req,res)=>{try{
 const pathname=new URL(req.url,'http://localhost').pathname;assert(pathname.startsWith('/cratetrail/'));
 const file=resolve(root,pathname.slice(12)||'index.html');assert(file.startsWith(root+'/'));
 const bytes=await readFile(file);res.writeHead(200,{'Content-Type':({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'})[extname(file)]});res.end(extname(file)==='.html' ? localPage(bytes.toString('utf8')) : bytes);
}catch{res.writeHead(404);res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port,url=origin+'/cratetrail/',arrow={U:'ArrowUp',D:'ArrowDown',L:'ArrowLeft',R:'ArrowRight'},errors=[];
let browser;
const active=async(page,id)=>page.locator('#'+id).click();
const upload=async(page,id,bytes)=>page.locator('#'+id).setInputFiles({name:'save.json',mimeType:'application/json',buffer:Buffer.from(bytes)});
const save=async page=>{const pending=page.waitForEvent('download');await active(page,'save-export');return readFile(await(await pending).path(),'utf8');};
const local=page=>page.evaluate(()=>localStorage.getItem('cratetrail.progress.v1'));
const waitText=(page,id,text)=>page.waitForFunction(([id,text])=>document.getElementById(id).textContent.includes(text),[id,text]);
async function device(width){
 const ctx=await browser.newContext({viewport:{width,height:730},acceptDownloads:true});const page=await ctx.newPage();
 page.on('pageerror',e=>errors.push(e.message));return page;
}
try{
 browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
 const a=await device(1280);await a.goto(url);await a.locator('#board .tile').first().waitFor();await active(a,'dispatch-later');
 for(const m of levels[0].solution)await a.keyboard.press(arrow[m]);
 await active(a,'next-btn');await a.keyboard.press(arrow[levels[1].solution[0]]);
 await active(a,'settings-btn');await a.locator('#theme-select').selectOption('light');await a.locator('#motion-toggle').check();await active(a,'settings-close');
 // Day 1001 since epoch maps to second puzzle. Normal and daily runs with the same board must stay independent.
 const day=new Date(1001*86400000).toISOString().slice(0,10);
 // Seed a legacy previously-saved daily as no arbitrary date picker exists now.
 await a.evaluate(([day,l])=>{const key='cratetrail.progress.v1', d=JSON.parse(localStorage.getItem(key));d.active={levelId:l.id,date:day};d.runs['daily:'+day+':'+l.id]={revision:l.revision,route:'',ms:0};localStorage.setItem(key,JSON.stringify(d));},[day,levels[1]]);await a.reload();await a.locator('#board .tile').first().waitFor();
 for(const m of levels[1].solution)await a.keyboard.press(arrow[m]);await active(a,'replay-btn');
 await a.keyboard.press(arrow[levels[1].solution[0]]);await a.waitForTimeout(1100);
 await active(a,'account-btn');await a.locator('#guest-name').fill('سليم');await a.locator('#guest-name').press('Enter');
 await waitText(a,'profile-status','saved');const text=await save(a);const expected=JSON.parse(text).progress;
 const key='daily:'+day+':'+levels[1].id;assert.equal(expected.active.date,day);assert(expected.runs[key].ms>=1000);
 assert.equal(expected.runs[key].route,levels[1].solution[0]);assert(expected.completed[levels[0].id]);assert(expected.daily[day]);assert(expected.runs[levels[1].id]);
 const b=await device(320);await b.goto(url);await active(b,'dispatch-later');await active(b,'account-btn');const before=await local(b);
 await upload(b,'save-file',text);await b.locator('#save-preview:visible').waitFor();
 assert.equal(await local(b),before);assert.match(await b.locator('#save-preview-title').innerText(),/سليم/);
 assert(await b.locator('#profile-dialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
 await active(b,'import-cancel');assert.equal(await local(b),before);
 const invalid=JSON.parse(text);invalid.progress.runs[key].revision='old';await upload(b,'save-file',JSON.stringify(invalid));await waitText(b,'profile-status','could not be imported');assert.equal(await local(b),before);
 await upload(b,'save-file',' '.repeat(6*1024*1024+1));await waitText(b,'profile-status','could not be imported');assert.equal(await local(b),before);
 await upload(b,'save-file',text);await b.locator('#save-preview:visible').waitFor();await active(b,'import-continue');
 const result=JSON.parse(await local(b));assert.deepEqual(result.settings,expected.settings);assert.deepEqual(result.daily,expected.daily);assert.deepEqual(result.completed,expected.completed);
 assert.equal(result.runs[key].route,expected.runs[key].route);assert(Math.abs(result.runs[key].ms-expected.runs[key].ms)<500);assert.equal(result.nickname,'سليم');assert.equal(await b.locator('#moves').innerText(),'1');assert.match(await b.locator('#level-kicker').innerText(),new RegExp(day));assert.equal(await b.locator('#daily-date').count(),0);assert.match(await b.locator('#level-kicker').innerText(),/Daily practice/i);
 await active(b,'leaderboard-btn');await waitText(b,'leaderboard-state','not connected');assert.equal(await b.locator('#personal-score').count(),0);assert(!/local best/i.test(await b.locator('#leaderboard-dialog').innerText()));await active(b,'leaderboard-close');
 await active(b,'account-btn');await upload(b,'save-file',text);await b.locator('#save-preview:visible').waitFor();await active(b,'import-replay');assert.equal(await b.locator('#moves').innerText(),'0');assert.deepEqual(JSON.parse(await local(b)).daily,expected.daily);
 // If another tab changes progress after preview, confirm must not clobber the newer save.
 await active(b,'account-btn');await upload(b,'save-file',text);await b.locator('#save-preview:visible').waitFor();
 const other=await local(b).then(s=>JSON.stringify({...JSON.parse(s),nickname:'Another tab'}));
 await b.evaluate(x=>localStorage.setItem('cratetrail.progress.v1',x),other);await active(b,'import-continue');await waitText(b,'profile-status','storage changed');assert.equal(await local(b),other);
 await active(b,'profile-close');await active(b,'pause-btn');assert.equal(await local(b),other,'later autosave did not overwrite another tab');
 // Browser migration from earlier releases: old inactive runs may lack revision.
 const c=await device(375);
 const legacy=JSON.parse(JSON.stringify(expected));
 delete legacy.runs[levels[1].id].revision;legacy.runs[levels[0].id].revision=null;
 await c.addInitScript(d=>{if(!localStorage.getItem('cratetrail.progress.v1'))localStorage.setItem('cratetrail.progress.v1',JSON.stringify(d));},legacy);
 await c.goto(url);await active(c,'account-btn');const migrated=JSON.parse(await save(c)).progress;
 for(const id of [levels[0].id,levels[1].id]){
  assert.deepEqual(migrated.runs[id],{...legacy.runs[id],revision:levels.find(l=>l.id===id).revision});
 }
 assert.deepEqual(errors,[]);console.log('Portable guest desktop → fresh 320px mobile: named save, normal + daily routes/bests, paused time, settings, preview/cancel, invalid/stale/oversized atomic refusal, Continue, Replay, and offline rankings passed.');
}finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
