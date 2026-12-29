import assert from 'node:assert/strict';
import { localPage } from './site-fixture.mjs';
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
const login='ريم 👨‍👩‍👧‍👦 می‌روم', token='fixture-opaque-app-token';
let starts=[],scores=[],categories=[],deletes=0,guests=0,keys=0,restores=0,browser;
let replacementToken=null,pendingPair=null,rotateDuringBoard=false;
const result={login,moves:first.solution.length,pushes:first.referencePushes,elapsedMs:4321,completedAt:Date.now()};
// Category-specific scores deliberately disagree on rank and completion date.
// First submission has a different date from the same player's later personal best.
const firstSolver={login:'earliest-player',moves:100,pushes:17,elapsedMs:20000,completedAt:Date.parse('2026-12-24T00:05:00.000Z')};
const boardScores=[
 {login,moves:24,pushes:8,elapsedMs:4321,completedAt:Date.parse('2026-12-26T00:10:00.000Z')},
 {login:'earliest-player',moves:12,pushes:9,elapsedMs:8000,completedAt:Date.parse('2026-12-25T00:20:00.000Z')},
 {login:'push-player',moves:32,pushes:7,elapsedMs:9500,completedAt:Date.parse('2026-12-27T00:30:00.000Z')},
 {login:'missing-date',moves:60,pushes:23,elapsedMs:20000},
 {login:'invalid-date',moves:70,pushes:24,elapsedMs:30000,completedAt:Number.MAX_SAFE_INTEGER},
];
const boardOrder={time:[0,1,2,3,4],moves:[1,0,2,3,4],pushes:[2,0,1,3,4]};
const dates=['2026-12-26','2026-12-25','2026-12-27',null,null];
try{
 browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 const ctx=await browser.newContext({viewport:{width:1440,height:1000},timezoneId:'America/Los_Angeles'});
 const page=await ctx.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));

 // Fulfil with the same static source, allowing only this loopback API in the test fixture.
 const html=localPage(await readFile(resolve(root,'index.html'),'utf8'),origin);
 await page.route(url,route=>route.fulfill({contentType:'text/html',body:html}));
 await page.route(origin+'/api/**',async route=>{
  const req=route.request(),u=new URL(req.url()),a=req.headers().authorization;
  const json=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(u.pathname==='/api/daily')return json({},404);
  if(u.pathname==='/api/guest'){assert.equal(a,undefined);guests++;return json({token,user:{kind:'guest',id:'test-id',login},expiresAt:Date.now()+120000},201);}
  if(u.pathname==='/api/guest/recovery'){assert.equal(a,'Bearer '+token);keys++;return json({recoveryCode:'test-private-transfer-key'});}
  if(u.pathname==='/api/guest/restore'){
   assert.equal(a,undefined);const body=req.postDataJSON();assert.equal(body.recoveryCode,'test-private-transfer-key');assert.match(body.replacementToken,/^[A-Za-z0-9_-]{43}$/);
   const pending=await page.evaluate(origin=>JSON.parse(localStorage.getItem('cratetrail.guest.session.v1:'+origin+':restore')),origin);assert.deepEqual(pending,body,'proof was durably saved before transfer');
   restores++;if(restores===1){pendingPair=body;return route.abort();} // drop before the server commits
   assert.deepEqual(body,pendingPair,'retry used the same proof');replacementToken=body.replacementToken;return route.abort(); // committed, response lost
  }
  if(u.pathname==='/api/session'){
   if(a!=='Bearer '+(replacementToken||token))return json({},401);
   if(replacementToken&&restores===2){restores++;return route.abort();} // status probe also lost
   return json({user:{kind:'guest',id:'test-id',login},expiresAt:Date.now()+120000});
  }
  if(u.pathname==='/api/leaderboard'){
   assert([undefined,'Bearer '+(replacementToken||token)].includes(a),'public or personal board');
   if(rotateDuringBoard){
    rotateDuringBoard=false;replacementToken='fixture-newer-same-browser-token';
    await page.evaluate(([origin,t])=>localStorage.setItem('cratetrail.guest.session.v1:'+origin,t),[origin,replacementToken]);return json({},401);
   }
   const levelId=u.searchParams.get('levelId'),revision=u.searchParams.get('revision'),category=u.searchParams.get('category');
   assert.equal(levelId,first.id);assert.equal(revision,first.revision);assert(['moves','pushes','time'].includes(category));categories.push(category);
   return json({levelId,revision,category,firstSolver,totalPlayers:193,myEntry:a?{...result,rank:182}:null,entries:boardOrder[category].map((i,index)=>({rank:index+1,...boardScores[i]}))});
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
 await page.locator('#board .tile').first().waitFor();await page.locator('#dispatch-later').click();assert.equal(guests,0,'offline play did not create an identity');
 await page.locator('#leaderboard-btn').click();
 await page.waitForFunction(()=>!document.querySelector('#ranked-first').hidden);
 // Assert the response order and every displayed score, not only the top player.
 // A renderer-side date sort, swapped fields, misleading first-to-solve claim,
 // local-time date conversion or missing date must fail this check.
 const verifyBoard=async category=>{
  await page.waitForFunction(()=>!document.querySelector('#rank-table').hidden);
  const firstCard=page.locator('#ranked-first');
  assert.match(await firstCard.innerText(),/First verified submission: earliest-player/);
  assert.equal(await firstCard.locator('time').innerText(),'2026-12-24 UTC');
  assert.equal(await firstCard.locator('time').getAttribute('datetime'),'2026-12-24T00:05:00.000Z');
  assert.match(await firstCard.innerText(),/0:20\.00/);
  assert.equal(await page.locator('[data-metric=time]').innerText(),'Fastest time');
  const rows=page.locator('#rank-rows tr');
  assert.equal(await rows.count(),boardOrder[category].length);
  for(const [rank,i] of boardOrder[category].entries()){
   const row=rows.nth(rank), cells=row.locator('td'), entry=boardScores[i];
   const seconds=Math.floor(entry.elapsedMs/1000), elapsed=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0')+'.'+String(entry.elapsedMs%1000).padStart(3,'0');
   assert.equal(await cells.nth(0).innerText(),String(rank+1));
   assert.equal(await cells.nth(1).innerText(),entry.login+'\n'+(dates[i]?dates[i]+' UTC':'Date unavailable'));
   assert.deepEqual(await cells.allInnerTexts().then(a=>a.slice(2)),[elapsed,String(entry.pushes),String(entry.moves)]);
   if(dates[i])assert.equal(await row.locator('time').getAttribute('datetime'),new Date(entry.completedAt).toISOString());
   else assert.equal(await row.locator('time').count(),0);
  }
 };
 await verifyBoard('time');
 for(const category of ['moves','pushes']){
  await page.locator('[data-metric='+category+']').click();
  await verifyBoard(category);
 }
 await page.setViewportSize({width:320,height:660});
 await verifyBoard('pushes');
 const fit=await page.locator('#leaderboard-dialog').evaluate(dialog=>({width:dialog.clientWidth,scrollWidth:dialog.scrollWidth,tableWidth:dialog.querySelector('table').clientWidth}));
 assert(fit.scrollWidth<=fit.width+1,`320px ranking dialog overflow: ${JSON.stringify(fit)}`);
 await page.setViewportSize({width:1440,height:1000});
 await page.locator('#ranked-start-btn').click();
 await page.waitForFunction(()=>!document.querySelector('#rank-banner').hidden&&document.querySelector('#rank-message').textContent.startsWith('Ranked run'));
 assert.equal(starts.length,1);assert.equal(guests,1);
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
 await page.reload();await page.waitForFunction(()=>!document.querySelector('#delete-scores-btn').hidden);
 assert(await page.locator('#rank-banner').isHidden(),'reload cannot resume ranking silently');
 for(const d of first.solution)await page.keyboard.press(arrow[d]);
 await page.locator('#victory-dialog[open]').waitFor();
 assert.equal(scores.length,1,'reload-resumed solve was not submitted');
 await page.locator('#victory-close').click();
 await page.locator('#leaderboard-btn').click();await page.waitForFunction(()=>document.querySelector('#my-rank').textContent.includes('182'));assert.match(await page.locator('#my-rank').innerText(),/193/);await page.locator('#leaderboard-close').click();
 await page.locator('#settings-btn').click();await page.locator('#delete-scores-btn').click();await page.locator('#delete-scores-cancel').click();
 assert.equal(deletes,0,'cancel never deletes scores');
 await page.locator('#settings-btn').click();await page.locator('#delete-scores-btn').click();await page.locator('#delete-scores-confirm').click();
 await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('Your public scores were removed.'));
 assert.equal(deletes,1);assert(['time','moves','pushes'].every(category=>categories.includes(category)));
 await page.locator('#account-btn').click();
 const readDownload=async button=>{const d=page.waitForEvent('download');await page.locator(button).click();return readFile(await(await d).path(),'utf8');};
 const practice=await readDownload('#save-export');assert(!practice.includes(token));assert(!practice.includes('test-private-transfer-key'));assert.equal(keys,0);
 await page.locator('#transfer-panel summary').click();const privateText=await readDownload('#transfer-export');
 assert.equal(keys,1);assert(!privateText.includes(token));assert.equal(JSON.parse(privateText).recoveryCode,'test-private-transfer-key');
 await page.locator('#transfer-file').setInputFiles({name:'private.json',mimeType:'application/json',buffer:Buffer.from(privateText)});
 await page.locator('#transfer-confirm:visible').waitFor();assert.equal(restores,0);await page.locator('#transfer-confirm').click();
 await page.waitForFunction(()=>document.querySelector('#profile-status').textContent.includes('Ranking transfer pending.')&&!document.querySelector('#transfer-retry').disabled);assert.equal(restores,1);
 assert(!page.url().includes('test-private'));
 const interrupted=await readDownload('#save-export');assert(!interrupted.includes(pendingPair.replacementToken));assert(!interrupted.includes('test-private-transfer-key'));
 await page.reload();await page.locator('#board .tile').first().waitFor();await page.locator('#account-btn').click();await page.locator('#transfer-panel summary').click();await page.locator('#transfer-retry').click();
 await page.waitForFunction(()=>document.querySelector('#profile-status').textContent.includes('Ranking transfer pending.')&&!document.querySelector('#transfer-retry').disabled);assert.equal(restores,3);
 await page.reload();
 await page.waitForFunction(origin=>localStorage.getItem('cratetrail.guest.session.v1:'+origin) && !localStorage.getItem('cratetrail.guest.session.v1:'+origin+':restore'),origin);
 assert.equal(await page.evaluate(origin=>localStorage.getItem('cratetrail.guest.session.v1:'+origin),origin),replacementToken);
 assert.equal(restores,3,'reload recognized committed transfer without consuming another key');
 // A second tab can replace the session while an older request is in flight.
 rotateDuringBoard=true;await page.locator('#leaderboard-btn').click();
 await page.locator('#rank-table:visible').waitFor();assert.equal(await page.evaluate(origin=>localStorage.getItem('cratetrail.guest.session.v1:'+origin),origin),replacementToken,'old rejected bearer did not delete newer identity');
 assert.deepEqual(errors,[]);
 console.log('Synthetic guest API UI: explicit guest identity, separate one-use recovery transport, reload/retry after two lost responses, personal placement beyond top list, first submission UTC date, all category rank orders and UTC dates (including missing/invalid), 320px fit, explicit rank start, legal replay, server time, hint/reload retirement and delete confirmation passed. No real backend accessed.');
}finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
