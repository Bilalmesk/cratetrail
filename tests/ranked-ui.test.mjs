import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { levels } from '../levels.js';
import { parseLevel, move, isSolved } from '../engine.js';
const {chromium}=createRequire(import.meta.url)('playwright');
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const files={'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml'};
const server=createServer(async(req,res)=>{
 try{
  const path=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
  const name=path==='/cratetrail/'?'index.html':path.startsWith('/cratetrail/')?path.slice('/cratetrail/'.length):'missing';
  const local=resolve(root,name);if(!local.startsWith(root+'/'))throw Error('outside');
  const bytes=await readFile(local);res.writeHead(200,{'Content-Type':files[extname(local)]||'application/octet-stream'});res.end(bytes);
 }catch{res.writeHead(404);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port,url=origin+'/cratetrail/';
const first=levels[0], arrow={U:'ArrowUp',D:'ArrowDown',L:'ArrowLeft',R:'ArrowRight'};
const login='fixture-user', token='fixture-opaque-app-token';
let starts=[],scores=[],categories=[],deletes=0,browser;
const result={login,moves:first.solution.length,pushes:first.referencePushes,elapsedMs:4321,completedAt:Date.now()};
try{
 browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 const ctx=await browser.newContext({viewport:{width:1440,height:1000}});
 const page=await ctx.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await ctx.addInitScript(()=>{try{if(!sessionStorage.getItem('cratetrail.api.session'))sessionStorage.setItem('cratetrail.api.session','fixture-opaque-app-token')}catch{}});
 // Fulfil with the same static source, changing only the deliberately blank API origin.
 const html=(await readFile(resolve(root,'index.html'),'utf8')).replace('name="cratetrail-api" content=""','name="cratetrail-api" content="'+origin+'"');
 await page.route(url,route=>route.fulfill({contentType:'text/html',body:html}));
 await page.route(origin+'/api/**',async route=>{
  const req=route.request(),u=new URL(req.url()),a=req.headers().authorization;
  const json=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(u.pathname==='/api/session'){assert.equal(a,'Bearer '+token);return json({user:{login},expiresAt:Date.now()+120000});}
  if(u.pathname==='/api/leaderboard'){
   assert.equal(a,undefined,'public ranking is not authenticated');
   const levelId=u.searchParams.get('levelId'),revision=u.searchParams.get('revision'),category=u.searchParams.get('category');
   assert.equal(levelId,first.id);assert.equal(revision,first.revision);assert(['moves','pushes','time'].includes(category));categories.push(category);
   return json({levelId,revision,category,firstSolver:result,entries:[{rank:1,...result}]});
  }
  if(u.pathname==='/api/attempts/start'){
   assert.equal(a,'Bearer '+token);
   const b=req.postDataJSON();assert.deepEqual(b,{levelId:first.id,revision:first.revision});
   const attempt={attemptId:'synthetic-attempt-'+(starts.length+1),startedAt:Date.now(),expiresAt:Date.now()+120000};
   starts.push(attempt);return json(attempt,201);
  }
  if(u.pathname==='/api/scores'){
   assert.equal(a,'Bearer '+token);
   const b=req.postDataJSON();
   assert.deepEqual(Object.keys(b).sort(),['attemptId','consent','levelId','moves','revision'].sort());
   assert.equal(b.attemptId,starts.at(-1).attemptId);assert.equal(b.levelId,first.id);assert.equal(b.revision,first.revision);assert.equal(b.consent,true);
   let state=parseLevel(first.rows);for(const d of b.moves){assert(!isSolved(state));const next=move(state,d);assert.notEqual(next,state);state=next;}assert(isSolved(state));
   scores.push(b);
   return json({result,best:result,improved:true});
  }
  if(u.pathname==='/api/scores/delete'){assert.equal(a,'Bearer '+token);assert.deepEqual(req.postDataJSON(),{confirm:true});deletes++;return json({removed:true});}
  throw Error('Unexpected API path '+u.pathname);
 });
 await page.goto(url);
 await page.waitForFunction(login=>document.querySelector('#account-status').textContent==='@'+login,login);
 await page.locator('#leaderboard-btn').click();
 await page.waitForFunction(()=>!document.querySelector('#ranked-first').hidden&&document.querySelector('#ranked-first').textContent.includes('First verified solve:'));
 assert.match(await page.locator('#rank-rows').innerText(),/@fixture-user/);
 await page.locator('#rank-category').selectOption('moves');
 await page.waitForFunction(()=>document.querySelector('#rank-table').hidden===false);
 await page.locator('#ranked-start-btn').click();
 await page.waitForFunction(()=>!document.querySelector('#rank-banner').hidden&&document.querySelector('#rank-message').textContent.startsWith('Ranked run'));
 assert.equal(starts.length,1);
 for(const d of first.solution)await page.keyboard.press(arrow[d]);
 await page.waitForFunction(()=>document.querySelector('#score-status').textContent.includes('Verified online time:'));
 assert.equal(scores.length,1);assert.match(await page.locator('#score-status').innerText(),/0:04\.32/);
 assert.equal(scores[0].moves,first.solution);
 await page.locator('#victory-close').click();
 await page.locator('#leaderboard-btn').click();
 await page.locator('#ranked-start-btn').click();
 await page.waitForFunction(()=>!document.querySelector('#rank-banner').hidden&&document.querySelector('#rank-message').textContent.startsWith('Ranked run'));
 assert.equal(starts.length,2);
 await page.locator('#hint-btn').click();assert(await page.locator('#rank-banner').isHidden());
 for(const d of first.solution)await page.keyboard.press(arrow[d]);
 await page.locator('#victory-dialog[open]').waitFor();
 assert.equal(scores.length,1,'hint-assisted run is local only');
 await page.locator('#victory-close').click();
 await page.locator('#leaderboard-btn').click();await page.locator('#ranked-start-btn').click();await page.waitForFunction(()=>!document.querySelector('#rank-banner').hidden&&document.querySelector('#rank-message').textContent.startsWith('Ranked run'));
 assert.equal(starts.length,3);
 await page.reload();await page.waitForFunction(login=>document.querySelector('#account-status').textContent==='@'+login,login);
 assert(await page.locator('#rank-banner').isHidden(),'reload cannot resume ranking silently');
 for(const d of first.solution)await page.keyboard.press(arrow[d]);
 await page.locator('#victory-dialog[open]').waitFor();
 assert.equal(scores.length,1,'reload-resumed solve was not submitted');
 await page.locator('#victory-close').click();
 await page.locator('#settings-btn').click();await page.locator('#delete-scores-btn').click();await page.locator('#delete-scores-cancel').click();
 assert.equal(deletes,0,'cancel never deletes scores');
 await page.locator('#settings-btn').click();await page.locator('#delete-scores-btn').click();await page.locator('#delete-scores-confirm').click();
 await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('Your public scores were removed.'));
 assert.equal(deletes,1);assert(categories.includes('time')&&categories.includes('moves'));
 assert.deepEqual(errors,[]);
 console.log('Synthetic API UI: signed-in session, first solver/category, explicit rank start, legal replay, server time, hint/reload retirement and delete confirmation passed. No real account or backend accessed.');
}finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
