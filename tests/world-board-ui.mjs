// World Board is a public, account-free read. All traffic in this test stays on loopback.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve, extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {localPage} from './site-fixture.mjs';
import {levels} from '../levels.js';
import {dailyInfo} from '../daily.js';
const root=fileURLToPath(new URL('../',import.meta.url));
const {chromium}=createRequire(import.meta.url)('playwright');
const server=createServer(async(req,res)=>{try{const url=new URL(req.url,'http://127.0.0.1');assert(url.pathname.startsWith('/cratetrail/'));const f=resolve(root,url.pathname.slice(12)||'index.html');assert(f.startsWith(root));const data=await readFile(f);res.writeHead(200,{'Content-Type':{'.html':'text/html','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml'}[extname(f)]});res.end(extname(f)==='.html'?localPage(data.toString(),origin):data);}catch{res.writeHead(404);res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
const first=levels[0],arrow={U:'ArrowUp',D:'ArrowDown',L:'ArrowLeft',R:'ArrowRight'},score={login:'Fast Finch',rank:1,moves:6,pushes:1,elapsedMs:3760,completedAt:1700000000000},me={...score,rank:72,login:'Guest',elapsedMs:5230};
try{for(const width of [320,375,1440]){
 const daily=width===375,receipt=dailyInfo(1000*86400000+3600000);
 const ctx=await browser.newContext({viewport:{width,height:780}}),p=await ctx.newPage();p.setDefaultTimeout(2500);const errors=[];p.on('pageerror',e=>errors.push(e.message));let guests=0,starts=0,submitted=0,release,allowBoard,phase='empty',gateBoard=false;
 await p.route(origin+'/api/**',async route=>{const req=route.request(),u=new URL(req.url()),send=(v,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(v)});
  if(u.pathname==='/api/daily')return daily?send(receipt):send({},404);
  if(u.pathname==='/api/guest'){guests++;return send({token:'fixture',user:{id:'id',kind:'guest',login:'Guest'}},201);}
  if(u.pathname==='/api/attempts/start'){assert.equal(req.postDataJSON().dailyDate,daily?receipt.date:undefined);starts++;await new Promise(r=>release=r);return send({...(daily?{dailyDate:receipt.date}:{}),attemptId:'attempt',startedAt:Date.now(),expiresAt:Date.now()+60000},201);}
  if(u.pathname==='/api/scores'){submitted++;assert.equal(req.postDataJSON().dailyDate,daily?receipt.date:undefined);assert.equal(req.postDataJSON().moves,first.solution);return send({result:me,best:me,improved:true});}
  if(u.pathname==='/api/leaderboard'){assert.equal(u.searchParams.get('dailyDate'),daily?receipt.date:null);if(gateBoard)await new Promise(r=>allowBoard=r);if(phase==='error')return send({},503);return send({...(daily?{dailyDate:receipt.date}:{}),levelId:first.id,revision:first.revision,category:u.searchParams.get('category'),totalPlayers:phase==='empty'?0:72,myEntry:phase==='filled'?me:null,firstSolver:phase==='filled'?{...score,login:'Early Finch',elapsedMs:61200}:null,entries:phase==='empty'?[]:[score]});}
  throw Error('Unexpected request '+u.pathname);
 });
 await p.goto(origin+'/cratetrail/');await p.locator('#board .tile').first().waitFor();
 // The pre-fix win button confusingly said View board, but merely closed the dialog.
 if(daily)await p.locator('#dispatch-play').click();else await p.locator('#dispatch-later').click();
 await p.keyboard.press(arrow[first.solution[0]]);if(!await p.locator('#victory-dialog').isVisible()){
   await p.waitForFunction(()=>document.getElementById('rank-message').textContent.includes('Waiting'));
   await p.keyboard.press(arrow[first.solution[0]]);assert.equal(await p.locator('#moves').innerText(),'0');
   for(let n=0;n<80&&!release;n++)await new Promise(r=>setTimeout(r,20));assert.equal(starts,1);phase='filled';release();
 }
 await p.locator('#victory-dialog[open]').waitFor();
 await p.locator('#finish-winner').waitFor();assert.equal(await p.locator('#finish-winner').innerText(),'Fast Finch');assert.match(await p.locator('#finish-place').innerText(),/#72 of 72/);
 const worldButton=p.getByRole('button',{name:/^View (world )?board$/i});await worldButton.click();
 assert(await p.locator('#leaderboard-dialog').isVisible(),'View board after winning must open the standings, not merely close the win popup');
 assert.equal(guests,1);assert.equal(starts,1);assert.equal(submitted,1);
 await p.locator('#rank-table:visible').waitFor();assert.match(await p.locator('#fastest-card').innerText(),/Fast Finch/);assert.match(await p.locator('#my-rank').innerText(),/#72/);assert(!/local best/i.test(await p.locator('#leaderboard-dialog').innerText()));
 assert(await p.locator('#leaderboard-dialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
 await p.locator('#leaderboard-close').click();phase='error';await p.locator('#leaderboard-btn').click();await p.locator('#board-retry:visible').waitFor();phase='empty';gateBoard=true;await p.locator('#board-retry').click();await p.waitForFunction(()=>document.getElementById('leaderboard-state').textContent.includes('Fetching'));for(let n=0;n<80&&!allowBoard;n++)await new Promise(r=>setTimeout(r,20));gateBoard=false;allowBoard();await p.waitForFunction(()=>document.getElementById('leaderboard-state').textContent.includes('No verified'));assert.equal(starts,1);assert.deepEqual(errors,[]);await ctx.close();console.log(width+'px: single start, buffered first move, global victory and empty/error/retry passed');
}
 // Losing eligibility or going offline must not silently publish private/restored gameplay.
 for(const mode of ['private','denied','import','navigation','pending-session','score-retry','board-retry','early-board']){
  const ctx=await browser.newContext({viewport:{width:375,height:800}}),p=await ctx.newPage();p.setDefaultTimeout(4000);
  const issues=[];p.on('pageerror',e=>issues.push(e.message));let guests=0,starts=0,posts=0,boardCalls=0,hold,release,ready;const starting=new Promise(r=>ready=r);
  if(mode==='pending-session')await p.addInitScript(o=>localStorage.setItem('cratetrail.guest.session.v1:'+o,'existing-token'),origin);
  await p.route(origin+'/api/**',async r=>{
    const req=r.request(),u=new URL(req.url());const out=(body={},status=200)=>r.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
    if(u.pathname==='/api/daily')return out({},404);
    if(u.pathname==='/api/session'){ready();await new Promise(f=>hold=f);return out({user:{kind:'guest',id:'one',login:'Guest'}});}
    if(u.pathname==='/api/guest'){guests++;return out({token:'fixture',user:{kind:'guest',id:'one',login:'Guest'}},201);}
    if(u.pathname==='/api/attempts/start'){starts++;ready();if(mode==='denied')return out({error:'rate_limited'},429);if(mode==='navigation')await new Promise(f=>release=f);return out({attemptId:'a',startedAt:Date.now(),expiresAt:Date.now()+360000});}
    if(u.pathname==='/api/scores'){posts++;if(mode==='early-board')await new Promise(f=>hold=f);if(mode==='score-retry'&&posts===1)return out({},503);return out({result:me,best:me,improved:true});}
    if(u.pathname==='/api/leaderboard'){boardCalls++;
      if(mode==='early-board'&&hold)return out({levelId:first.id,revision:first.revision,category:u.searchParams.get('category'),totalPlayers:0,myEntry:null,entries:[]});
      if(mode==='board-retry'&&boardCalls===1)return out({},503);
      return out({levelId:first.id,revision:first.revision,category:u.searchParams.get('category'),totalPlayers:72,myEntry:me,entries:[score]});}
    throw Error('Unexpected API route '+u.pathname);
  });
  await p.goto(origin+'/cratetrail/');await p.locator('#dispatch-later').click();
  if(mode==='pending-session'){
    await starting;await p.locator('#leaderboard-btn').click();await p.locator('#rank-table:visible').waitFor();
    assert.equal(boardCalls,1);assert.equal(starts,0);assert.equal(guests,0);hold();
  }else{
    if(mode==='private')await p.locator('#practice-only').click();
    if(mode==='import'){
      // Load a verified blank route: even this must not start or post until the player explicitly restarts.
      const {serializeSave}=await import('../profile.js');
      const save=await serializeSave({nickname:'',active:{levelId:first.id,date:null},completed:{},daily:{},settings:{theme:'dark',timer:true,motion:false},runs:{[first.id]:{route:'',ms:0,revision:first.revision}}});
      await p.locator('#account-btn').click();await p.locator('#save-file').setInputFiles({name:'progress.json',mimeType:'application/json',buffer:Buffer.from(save)});await p.locator('#import-replay').click();
    }
    await p.keyboard.press(arrow[first.solution[0]]);
    if(mode==='navigation'){
      await starting;await p.locator('#leaderboard-btn').click();release();await p.locator('#rank-table:visible').waitFor();
      await p.waitForFunction(()=>document.getElementById('rank-banner').hidden);
      assert.equal(await p.locator('#moves').innerText(),'0');assert.equal(posts,0);
    }else{
      await p.locator('#victory-dialog[open]').waitFor();
      if(['private','denied','import'].includes(mode)){assert.equal(posts,0);assert.equal(starts,mode==='denied'?1:0);assert.equal(guests,mode==='denied'?1:0);assert(await p.locator('#finish-standing').isHidden());}
      else if(mode==='early-board'){
        await p.locator('#victory-board').click();await p.locator('[data-metric=pushes]').click();
        await p.waitForFunction(()=>document.getElementById('leaderboard-state').textContent.includes('No verified'),null,{timeout:2500});
        const resolveScore=hold;hold=null;resolveScore();
        await p.locator('#rank-table:visible').waitFor({timeout:2500});assert.equal(await p.locator('[data-metric=pushes]').getAttribute('aria-pressed'),'true');
        assert.match(await p.locator('#my-rank').innerText(),/#72/);assert.equal(posts,1);
      }else if(mode==='score-retry'){await p.locator('#submit-score-btn:visible').click();await p.locator('#finish-winner:visible').waitFor();assert.equal(posts,2);assert.equal(starts,1);}
      else {await p.locator('#finish-retry:visible').click();await p.locator('#finish-winner:visible').waitFor();assert.equal(posts,1);assert.equal(boardCalls,2);}
    }
  }
  assert.deepEqual(issues,[]);await ctx.close();console.log(mode+' browser contract passed');
 }
}finally{await browser.close();await new Promise(r=>server.close(r));}
