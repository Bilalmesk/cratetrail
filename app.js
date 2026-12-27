import { parseLevel, move, isSolved, positionKey } from './engine.js';
import { levels, packs } from './levels.js';

const $ = id => document.getElementById(id);
const storageKey = 'cratetrail.progress.v1';
const tokenKey = 'cratetrail.api.session';
const verifierKey = 'cratetrail.api.verifier';
const dirs = {ArrowUp:'U',ArrowDown:'D',ArrowLeft:'L',ArrowRight:'R',w:'U',a:'L',s:'D',d:'R',W:'U',A:'L',S:'D',D:'R'};
const delta = {U:[0,-1],D:[0,1],L:[-1,0],R:[1,0]};
const dirName = {U:'up',D:'down',L:'left',R:'right'};
const icons = ['◇','▣','◈','✳','◒','⬡','◆','□'];
const byId = new Map(levels.map(l => [l.id,l]));
const packLevels = new Map(packs.map(p => [p.id,levels.filter(l=>l.pack===p.id)]));
const defaults = () => ({completed:{},daily:{},runs:{},active:{levelId:levels[0].id,date:null},settings:{theme:'dark',timer:true,motion:false}});
const validDate = s => typeof s==='string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s+'T00:00:00Z')) && new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
const today = () => new Date().toISOString().slice(0,10);
const keyOf = (id,date) => date ? 'daily:'+date+':'+id : id;
const dateLevel = date => {
  const day=Math.floor(Date.parse(date+'T00:00:00Z')/86400000);
  return levels[((day%levels.length)+levels.length)%levels.length];
};
const number = (value,max=Number.MAX_SAFE_INTEGER) => typeof value==='number' && Number.isFinite(value) && value>=0 && value<=max;
const scoreValid = o => o && number(o.moves) && Number.isInteger(o.moves) && number(o.pushes) && Number.isInteger(o.pushes) && o.pushes<=o.moves && number(o.ms);
function loadData() {
  const d=defaults();
  try {
    const raw=JSON.parse(localStorage.getItem(storageKey)||'null');
    if (!raw || typeof raw!=='object') return d;
    for (const [id,val] of Object.entries(raw.completed||{})) if(byId.has(id)&&scoreValid(val)) d.completed[id]=val;
    for (const [date,val] of Object.entries(raw.daily||{})) if(validDate(date)&&scoreValid(val)&&byId.has(val.levelId)&&dateLevel(date).id===val.levelId) d.daily[date]=val;
    for (const [key,val] of Object.entries(raw.runs||{})) {
      if(!val||typeof val.route!=='string'||!/^[UDLR]*$/.test(val.route)||val.route.length>30000||!number(val.ms))continue;
      if (!byId.has(key)) {
        const match=key.match(/^daily:(\d{4}-\d{2}-\d{2}):(.+)$/);
        if (!match||!validDate(match[1])||dateLevel(match[1]).id!==match[2]) continue;
      }
      d.runs[key]={route:val.route,ms:val.ms,revision:typeof val.revision==='string'?val.revision:null};
    }
    const a=raw.active;
    if(a&&byId.has(a.levelId)&&(!a.date||(validDate(a.date)&&dateLevel(a.date).id===a.levelId))) d.active={levelId:a.levelId,date:a.date||null};
    if(raw.settings?.theme==='light') d.settings.theme='light';
    if(typeof raw.settings?.timer==='boolean') d.settings.timer=raw.settings.timer;
    if(typeof raw.settings?.motion==='boolean') d.settings.motion=raw.settings.motion;
  } catch {}
  return d;
}
let data = loadData(), storageWarned=false, level, date=null, state, route=[], historyStates=[], elapsed=0, startedAt=null;
let tileNodes=new Map(), hintTarget=null, pointer=null, toastTimeout=null, focusBefore=null;
const modalOpen=()=>!!document.querySelector("dialog[open]");
const isPaused=()=>$("pause-dialog").open;
let session={user:null, token:null, connected:false, error:null}, leaderboardEpoch=0, authEpoch=0, submittedKey=null;
let rankedAttempt=null, rankedPending=false, rankedEpoch=0, scorePending=false;
let apiOrigin=null;
try {
  const config=document.querySelector('meta[name="cratetrail-api"]')?.content.trim();
  if(config) {
    const u=new URL(config);
    if((u.protocol==='https:'||(u.protocol==='http:'&&['localhost','127.0.0.1'].includes(u.hostname))) && !u.username && !u.password && !u.search && !u.hash && u.pathname==='/') apiOrigin=u.origin;
  }
} catch {}
function notify(text) {
  $('toast').textContent=text; $('toast').hidden=false; clearTimeout(toastTimeout);
  toastTimeout=setTimeout(()=>{$('toast').hidden=true;},4200);
}
function writeData() {
  try { localStorage.setItem(storageKey,JSON.stringify(data)); }
  catch { if(!storageWarned){storageWarned=true;notify('This browser cannot save progress. You can still play in this tab.');} }
}
function timeMs() { return elapsed+(startedAt===null?0:Math.max(0,performance.now()-startedAt)); }
function timeText(ms) { const s=Math.floor(ms/1000);return Math.floor(s/60)+':'+String(s%60).padStart(2,'0'); }
function stopClock() { if(startedAt!==null){elapsed=timeMs();startedAt=null;} }
function resumeClock() { if(!isPaused()&&!document.hidden&&!modalOpen()&&route.length&&!isSolved(state)&&startedAt===null) startedAt=performance.now(); }
function saveAttempt() {
  if(!level||!state)return;
  data.active={levelId:level.id,date};
  data.runs[keyOf(level.id,date)]={route:route.join(''),ms:timeMs(),revision:level.revision||null};
  // Keep bounded saved attempts. Completion records remain independently.
  const keys=Object.keys(data.runs);
  if(keys.length>160) {
    const active=keyOf(level.id,date);
    for(const k of keys){if(k!==active&&Object.keys(data.runs).length>160)delete data.runs[k];}
  }
  writeData();
}
function replay(lvl, moves) {
  const first=parseLevel(lvl.rows), hist=[first], accepted=[];
  let s=first;
  if(typeof moves==='string'&&/^[UDLR]*$/.test(moves)&&moves.length<=30000) {
    for(const d of moves) {
      if(isSolved(s))break;
      const n=move(s,d);
      if(n===s)break;
      s=n;hist.push(s);accepted.push(d);
    }
  }
  return {state:s,history:hist,route:accepted};
}
function packFor(l=level) { return packs.find(p=>p.id===l.pack); }
function normalAvailable(l) {
  const list=packLevels.get(l.pack)||[], index=list.findIndex(x=>x.id===l.id);
  return index===0||!!data.completed[l.id]||(index>0&&!!data.completed[list[index-1].id]);
}
function getNeighbor(offset) {
  if(date)return null;
  const list=packLevels.get(level.pack)||[];
  const i=list.findIndex(l=>l.id===level.id);
  return list[i+offset]||null;
}
function resetHint(){hintTarget=null;$('hint-message').hidden=true;$('hint-message').textContent='';}
function openLevel(l,dateValue=null,{saveOld=true,reset=false}={}) {
  if(!l)return;
  if(saveOld) { stopClock();saveAttempt(); }
  rankedEpoch++;rankedAttempt=null;rankedPending=false;scorePending=false;
  date=dateValue;level=l;startedAt=null;submittedKey=null;refreshRankBanner();
  const saved=reset?null:data.runs[keyOf(l.id,date)];
  const attempt=(saved&&(!saved.revision||saved.revision===(l.revision||null)))?saved:null;
  const restored=replay(l,attempt?.route||'');
  state=restored.state;route=restored.route;historyStates=restored.history;
  elapsed=attempt&&restored.route.join('')===attempt.route?attempt.ms:0;
  resetHint();
  buildBoard();
  renderHeader();
  render();
  renderCollections();
  resumeClock();
  saveAttempt();
}
function renderHeader() {
  const p=packFor(), list=packLevels.get(level.pack)||[], n=list.findIndex(l=>l.id===level.id)+1;
  $('level-kicker').textContent=date?'Daily trail · '+date:(p?.name||'Collection')+' · '+n+' / '+list.length;
  $('level-title').textContent=level.title||'Puzzle '+n;
  const best=date?data.daily[date]:data.completed[level.id];
  const intro=date?'Daily puzzle. Rankings compare this level, not the date.':p?.description||'Push every crate onto a marked target.';
  $('level-description').textContent=intro+(best?' Local best: '+best.pushes+' pushes · '+best.moves+' moves.':'');
  $('level-position').textContent=date?'Daily':n+' / '+list.length;
  $('board-size').textContent=state.width+' × '+state.height;
}
function buildBoard() {
  const board=$('board');
  board.style.setProperty('--cols',state.width);board.style.setProperty('--rows',state.height);
  board.replaceChildren();tileNodes=new Map();
  const fragment=document.createDocumentFragment();
  for(let y=0;y<state.height;y++)for(let x=0;x<state.width;x++){
    const k=positionKey(x,y), tile=document.createElement('div');
    tile.className='tile '+(state.walls.has(k)?'wall':state.floor.has(k)?'floor':'void');
    tile.dataset.position=k;
    if(state.targets.has(k)){const mark=document.createElement('span');mark.className='target-mark';tile.append(mark);}
    tileNodes.set(k,tile);fragment.append(tile);
  }
  board.append(fragment);
}
function render() {
  for(const tile of tileNodes.values()) {
    tile.querySelector('.crate')?.remove();tile.querySelector('.player')?.remove();
    tile.classList.remove('hinted');
  }
  let placed=0;
  for(const k of state.crates){
    const tile=tileNodes.get(k), crate=document.createElement('span'), onTarget=state.targets.has(k);
    crate.className='crate'+(onTarget?' placed':''); if(onTarget)placed++;
    tile?.append(crate);
  }
  const player=document.createElement('span');player.className='player';
  const foot=document.createElement('span');foot.className='player-foot';player.append(foot);
  tileNodes.get(positionKey(state.player.x,state.player.y))?.append(player);
  if(hintTarget)tileNodes.get(hintTarget)?.classList.add('hinted');
  $('moves').textContent=state.moves;$('pushes').textContent=state.pushes;
  $('elapsed').textContent=timeText(timeMs());$('placed').textContent=placed+' / '+state.targets.size;
  $('board').setAttribute('aria-label',`Puzzle ${state.width} by ${state.height}. Player at column ${state.player.x+1}, row ${state.player.y+1}. ${placed} of ${state.targets.size} crates placed. ${state.moves} moves.`);
  $('undo-btn').disabled=historyStates.length<2;
  $('prev-level-btn').disabled=!getNeighbor(-1);
  $('next-level-btn').disabled=!getNeighbor(1)||!normalAvailable(getNeighbor(1));
  $('hint-btn').disabled=isSolved(state);
  const status=isSolved(state)?'All crates placed. Trail complete.':isPaused()?'Game paused.':placed===state.targets.size-1&&placed>0?'Just one crate to go.':route.length?placed+' of '+state.targets.size+' crates in place.':'Ready when you are.';
  $('board-feedback').textContent=status;
}
function step(dir) {
  if(isPaused()||modalOpen()||rankedPending||!state||isSolved(state)||!delta[dir])return;
  if(rankedAttempt&&Date.now()>=rankedAttempt.expiresAt)cancelRanked('Ranked attempt expired. Continue locally or start a new ranked run.');
  const next=move(state,dir);
  if(next===state){
    $('board-feedback').textContent='That way is blocked. Try another route.';
    return;
  }
  if(route.length>=30000){notify('This attempt has reached its move limit. Undo or restart.');return;}
  resetHint();
  state=next;historyStates.push(state);route.push(dir);
  resumeClock();
  if(isSolved(state)){
    stopClock();saveAttempt();recordWin();render();showVictory();
    if(rankedAttempt)void submitScore();
  } else {render();saveAttempt();}
}
function undo() {
  if(isPaused()||modalOpen()||rankedPending||historyStates.length<2)return;
  if(isSolved(state)&&rankedAttempt)cancelRanked('Completed ranked run ended. Undo continues locally.');
  resetHint();historyStates.pop();route.pop();state=historyStates.at(-1);submittedKey=null;
  if(!route.length){stopClock();}else resumeClock();
  render();saveAttempt();
}
function restart() {
  if(!level||rankedPending)return;
  if(rankedAttempt&&!isSolved(state)){void startRankedRun(true);return;}
  closeAll();stopClock();
  openLevel(level,date,{reset:true,saveOld:false});
  $('board-feedback').textContent='A fresh start. Make your first move.';
}
function scoreBetter(old,now) {
  return !old||now.pushes<old.pushes||(now.pushes===old.pushes&&now.moves<old.moves)||(now.pushes===old.pushes&&now.moves===old.moves&&now.ms<old.ms);
}
function recordWin() {
  const now={moves:state.moves,pushes:state.pushes,ms:Math.round(timeMs())};
  if(date){
    if(scoreBetter(data.daily[date],now))data.daily[date]={...now,levelId:level.id};
  }else if(scoreBetter(data.completed[level.id],now))data.completed[level.id]=now;
  writeData();renderCollections();
}
function showVictory() {
  $('victory-copy').textContent=date?'Daily trail complete. Your local result is saved.':'Every crate found its place. Your next trail is waiting.';
  const stats=$('victory-stats');stats.replaceChildren();
  for(const [i,label,value] of [[0,'Moves',state.moves],[1,'Pushes',state.pushes],[2,'Time',timeText(timeMs())]]){
    if(i)stats.append(document.createTextNode(' · '));
    const bold=document.createElement('strong');bold.textContent=value;stats.append(bold,document.createTextNode(' '+label.toLowerCase()));
  }
  const next=getNeighbor(1);$('next-btn').textContent=next?'Next puzzle →':'Choose a puzzle →';
  updateScoreButton();
  openDialog($('victory-dialog'));
}
function hint(){
  if(isSolved(state)||isPaused()||modalOpen()||rankedPending)return;
  if(rankedAttempt)cancelRanked('Guide used. This attempt now continues as guest, not ranked.');
  const guide=typeof level.solution==='string'?level.solution:Array.isArray(level.solution)?level.solution.join(''):'';
  let guideState=parseLevel(level.rows), found=-1;
  const current=()=>guideState.player.x===state.player.x&&guideState.player.y===state.player.y&&guideState.crates.size===state.crates.size&&[...guideState.crates].every(k=>state.crates.has(k));
  for(let i=0;i<guide.length;i++){
    if(current()){found=i;break;}
    const n=move(guideState,guide[i]);if(n===guideState)break;guideState=n;if(isSolved(n))break;
  }
  const msg=$('hint-message');msg.hidden=false;
  if(found<0||!delta[guide[found]]){
    hintTarget=null;
    msg.textContent='Your current route is outside the saved guide. Undo toward an earlier position or restart to follow it. Other solutions may exist.';
  }else{
    const d=guide[found], [dx,dy]=delta[d];hintTarget=positionKey(state.player.x+dx,state.player.y+dy);
    msg.textContent='One verified continuation: move '+dirName[d]+'. The guide is not guaranteed to be the shortest solution.';
  }
  render();
}
function renderCollections() {
  const total=Object.keys(data.completed).length;
  $('progress-label').textContent=total+' / '+levels.length;
  $('progress-bar').setAttribute('aria-valuemax',String(levels.length));$('progress-bar').setAttribute('aria-valuenow',String(total));
  $('progress-fill').style.width=(total/levels.length*100)+'%';
  $('progress-caption').textContent=total===levels.length?'All trails completed!':'Complete puzzles to open the next level.';
  $('pack-count').textContent=packs.length;
  $('pack-list').replaceChildren();
  packs.forEach((p,i)=>{
    const list=packLevels.get(p.id)||[],done=list.filter(x=>data.completed[x.id]).length;
    const b=document.createElement('button');b.className='pack-button';b.setAttribute('aria-current',String(!date&&level.pack===p.id));
    const icon=document.createElement('span');icon.className='pack-icon';icon.setAttribute('aria-hidden','true');icon.textContent=icons[i%icons.length];
    const txt=document.createElement('span'),name=document.createElement('strong'),desc=document.createElement('span');
    name.className='pack-title';name.textContent=p.name;desc.className='pack-detail';desc.textContent=done+' / '+list.length+' cleared';
    txt.append(name,desc);b.append(icon,txt);
    b.addEventListener('click',()=>openPicker(p.id));$('pack-list').append(b);
  });
}
function fillLevelGrid(packId) {
  const p=packLevels.get(packId)||[];const grid=$('level-grid');grid.replaceChildren();
  p.forEach((l,i)=>{
    const b=document.createElement('button');b.textContent=i+1;
    b.disabled=!normalAvailable(l);
    b.className=(data.completed[l.id]?'completed ':'')+(!date&&l.id===level.id?'current':'');
    b.setAttribute('aria-label',`Level ${i+1}: ${l.title||'Puzzle'}${data.completed[l.id]?', completed':b.disabled?', locked':''}`);
    b.addEventListener('click',()=>{closeDialog($('levels-dialog'));openLevel(l);$('game').focus({preventScroll:true});});
    grid.append(b);
  });
}
function openPicker(packId=level.pack) {
  const select=$('pack-select');select.replaceChildren();
  for(const p of packs){const o=document.createElement('option');o.value=p.id;o.textContent=p.name;select.append(o);}
  select.value=packId;fillLevelGrid(select.value);openDialog($('levels-dialog'));
}
function selectDaily(value=today()) {
  if(!validDate(value)){notify('Choose a valid date.');return;}
  const daily=dateLevel(value);openLevel(daily,value);$('daily-date').value=value;
}
function applySettings() {
  document.documentElement.dataset.theme=data.settings.theme;
  document.documentElement.dataset.reduceMotion=String(data.settings.motion);
  $('theme-select').value=data.settings.theme;$('timer-toggle').checked=data.settings.timer;
  $('motion-toggle').checked=data.settings.motion;$('time-stat').hidden=!data.settings.timer;
}
function openDialog(d) {
  if(d.open)return;
  if(!modalOpen())focusBefore=document.activeElement;
  stopClock();saveAttempt();
  d.showModal();
}
function closeDialog(d) {
  if(d.open)d.close();
  if(!modalOpen())resumeClock();
}
function closeAll(){for(const d of document.querySelectorAll('dialog[open]'))d.close();}
for(const d of document.querySelectorAll('dialog')) {
  d.addEventListener('close',()=>{
    if(!modalOpen()) {
      resumeClock();
      if(focusBefore?.isConnected)focusBefore.focus({preventScroll:true});
      focusBefore=null;
      render();
    }
  });
}
function pause(){if(!isPaused()){$('pause-dialog').querySelector('.modal-text').textContent=rankedAttempt?'Local timer paused. The global server clock keeps running until submission.':'Your progress is safe. The timer is stopped.';openDialog($('pause-dialog'));render();}}
function resume(){closeDialog($('pause-dialog'));render();}

async function api(path,{method='GET',body,auth=false}={}) {
  if(!apiOrigin)throw Error('Service unavailable');
  const headers={'Accept':'application/json'};
  if(body!==undefined)headers['Content-Type']='application/json';
  if(auth&&session.token)headers.Authorization='Bearer '+session.token;
  const controller=new AbortController(), deadline=setTimeout(()=>controller.abort(),12000);
  try{
    const res=await fetch(apiOrigin+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',signal:controller.signal});
    if(!res.ok){const e=Error('Request failed');e.status=res.status;throw e;}
    return await res.json();
  }finally{clearTimeout(deadline);}
}
function getSessionStorage(k){try{return sessionStorage.getItem(k);}catch{return null;}}
function putSessionStorage(k,v){try{sessionStorage.setItem(k,v);return true;}catch{return false;}}
function removeSessionStorage(k){try{sessionStorage.removeItem(k);}catch{}}
function base64url(bytes){return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');}
function safeLogin(v){return typeof v==='string'&&/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/.test(v)?v:null;}
function updateOnline(){
  const account=$('account-btn'), rankSign=$('ranking-signin-btn');
  $('account-status').textContent=session.user?'@'+session.user.login:apiOrigin?(session.error?'Guest · service unavailable':'Guest mode'):'Playing locally';
  account.textContent=session.user?'Sign out':'Sign in with GitHub';
  account.setAttribute('aria-label',session.user?'Sign out of CrateTrail':'Sign in with GitHub');
  account.disabled=!apiOrigin;
  rankSign.hidden=!!session.user||!apiOrigin;
  $('ranked-start-panel').hidden=!session.user||!session.token||!apiOrigin||typeof level?.revision!=='string';
  $('delete-scores-btn').hidden=!session.user||!session.token;
  updateScoreButton();refreshRankBanner();
}
async function beginSignIn(){
  if(!apiOrigin){notify('Global accounts are not configured. Guest play works without signing in.');return;}
  if(!globalThis.crypto?.subtle){notify('GitHub sign-in needs a secure HTTPS page.');return;}
  try{
    const verifier=base64url(crypto.getRandomValues(new Uint8Array(32)));
    if(!putSessionStorage(verifierKey,verifier))throw Error('storage');
    const challenge=base64url(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))));
    stopClock();saveAttempt();
    location.assign(apiOrigin+'/auth/github?challenge='+encodeURIComponent(challenge));
  }catch{notify('Could not start sign-in. Allow browser session storage and try again.');}
}
async function signOut(){
  if(!session.token)return;
  const call=api('/api/logout',{method:'POST',auth:true});
  cancelRanked();session.token=null;session.user=null;removeSessionStorage(tokenKey);updateOnline();
  try{await call;}catch{notify('The service could not confirm remote sign-out. Local access was cleared.');}
}
async function initOnline(){
  const hash=new URLSearchParams(location.hash.slice(1)), ticket=hash.get('signin'), authError=hash.get('auth_error');
  if(ticket||authError){history.replaceState(null,'',location.pathname+location.search);}
  updateOnline();if(!apiOrigin)return;
  const epoch=++authEpoch;
  try{
    if(ticket){
      const verifier=getSessionStorage(verifierKey);removeSessionStorage(verifierKey);
      if(!verifier||!(/^[A-Za-z0-9_-]{20,200}$/).test(ticket))throw Error('invalid ticket');
      const response=await api('/api/session/exchange',{method:'POST',body:{ticket,verifier}});
      if(typeof response.token!=='string'||response.token.length>1000||!safeLogin(response.user?.login))throw Error('invalid response');
      if(!putSessionStorage(tokenKey,response.token))throw Error('storage unavailable');
      session.token=response.token;session.user={login:response.user.login};notify('Signed in to CrateTrail.');
    }else{
      if(authError){removeSessionStorage(verifierKey);notify('GitHub sign-in was not completed.');}
      const existing=getSessionStorage(tokenKey);
      if(existing){
        session.token=existing;const response=await api('/api/session',{auth:true});
        if(!safeLogin(response.user?.login))throw Error('invalid session');
        session.user={login:response.user.login};
      }
    }
    session.connected=true;session.error=null;
  }catch(e){session.error=true;session.user=null;session.token=null;removeSessionStorage(tokenKey);if(ticket)notify('Sign-in could not be completed. Try again.');}
  if(epoch===authEpoch)updateOnline();
}
function refreshRankBanner(){
  const banner=$('rank-banner');
  banner.hidden=!rankedAttempt&&!rankedPending;
  $('rank-cancel-btn').disabled=rankedPending||scorePending;
  $('rank-message').textContent=rankedPending?'Waiting for verified ranked start…':(state&&isSolved(state))?'Ranked replay complete.':'Ranked run · server clock continues through pauses.';
}
function cancelRanked(message){
  rankedEpoch++;rankedAttempt=null;rankedPending=false;scorePending=false;refreshRankBanner();
  updateScoreButton();if(message)notify(message);
}
async function startRankedRun(restarting=false){
  if(!apiOrigin||!session.user||!session.token||!level.revision||rankedPending)return;
  const l=level, runDate=date, capturedToken=session.token, epoch=++rankedEpoch;
  rankedAttempt=null;rankedPending=true;stopClock();refreshRankBanner();
  $('ranked-start-btn').disabled=true;
  try{
    const r=await api('/api/attempts/start',{method:'POST',auth:true,body:{levelId:l.id,revision:l.revision}});
    if(typeof r.attemptId!=='string'||r.attemptId.length>200||!Number.isSafeInteger(r.startedAt)||!Number.isSafeInteger(r.expiresAt)||r.expiresAt<=r.startedAt)throw Error('invalid attempt');
    if(epoch!==rankedEpoch||level.id!==l.id||runDate!==date||capturedToken!==session.token||(!restarting&&!$('leaderboard-dialog').open))return;
    closeAll();
    openLevel(l,runDate,{reset:true});
    rankedAttempt={id:r.attemptId,levelId:l.id,revision:l.revision,startedAt:r.startedAt,expiresAt:r.expiresAt};
    rankedPending=false;refreshRankBanner();updateScoreButton();
    notify('Ranked run started. The server clock is running.');
  }catch{
    if(epoch===rankedEpoch){rankedPending=false;rankedAttempt=null;refreshRankBanner();resumeClock();notify('Could not start a ranked run. Your local puzzle is still available.');}
  }finally{
    if(epoch===rankedEpoch&&rankedPending){rankedPending=false;refreshRankBanner();resumeClock();}
    $('ranked-start-btn').disabled=false;
  }
}
function resultValid(r){
  return r&&safeLogin(r.login)&&Number.isSafeInteger(r.moves)&&r.moves>=0&&Number.isSafeInteger(r.pushes)&&r.pushes>=0&&r.pushes<=r.moves&&Number.isSafeInteger(r.elapsedMs)&&r.elapsedMs>=0;
}
function globalTime(ms){const x=Math.max(0,Math.floor(ms/1000));return Math.floor(x/60)+':'+String(x%60).padStart(2,'0')+'.'+String(Math.floor(ms%1000/10)).padStart(2,'0');}
// Completion dates come from accepted server submissions, never the local timer.
function completionDate(ms){
  if(Number.isSafeInteger(ms)&&ms>=0){
    const date=new Date(ms);
    if(date.getUTCFullYear()<=9999){
      const time=document.createElement('time');time.className='rank-completion';
      time.dateTime=date.toISOString();time.textContent=time.dateTime.slice(0,10)+' UTC';
      return time;
    }
  }
  // A missing or invalid date must not remove or re-rank an otherwise valid score.
  const unavailable=document.createElement('span');unavailable.className='rank-completion';unavailable.textContent='Date unavailable';
  return unavailable;
}
function updateScoreButton(){
  if(!state||!level)return;
  const btn=$('submit-score-btn'), txt=$('score-status');
  const ready=!!rankedAttempt&&!!session.user&&!!session.token&&isSolved(state)&&rankedAttempt.levelId===level.id&&rankedAttempt.revision===level.revision;
  btn.hidden=!ready||scorePending||submittedKey===rankedAttempt?.id+':'+route.join('');
  btn.disabled=!ready||scorePending;
  if(!ready&&!scorePending){txt.hidden=true;txt.textContent='';}
}
async function submitScore(){
  if(!rankedAttempt||scorePending||!session.user||!session.token||!isSolved(state)||rankedAttempt.levelId!==level.id||rankedAttempt.revision!==level.revision)return;
  const attempt=rankedAttempt,captured={levelId:level.id,revision:level.revision,attemptId:attempt.id,moves:route.join(''),consent:true};
  const scoreKey=attempt.id+':'+captured.moves;
  if(submittedKey===scoreKey)return;
  scorePending=true;updateScoreButton();refreshRankBanner();
  const status=$('score-status');status.hidden=false;status.textContent='Submitting the completed move replay…';
  try{
    const r=await api('/api/scores',{method:'POST',auth:true,body:captured});
    if(!resultValid(r.result)||!resultValid(r.best))throw Error('invalid score');
    if(rankedAttempt===attempt){
      submittedKey=scoreKey;
      status.textContent='Verified online time: '+globalTime(r.result.elapsedMs)+'. '+r.result.pushes+' pushes, '+r.result.moves+' moves.'+(r.improved?' New personal best.':'');
    }
  }catch(e){if(rankedAttempt===attempt)status.textContent=e.status===401?'Sign in again for a new ranked run. Your local result is safe.':'Could not submit this ranked replay. You may retry while the attempt is still valid. Your local result is safe.';}
  if(rankedAttempt===attempt){scorePending=false;updateScoreButton();refreshRankBanner();}
}
async function openRankings(){
  const dlg=$('leaderboard-dialog');
  if(!dlg.open)openDialog(dlg);
  const category=$('rank-category').value;
  $('leaderboard-scope').textContent=level.title+(date?' · Rankings compare this puzzle, not the daily date.':'');
  const stateEl=$('leaderboard-state'), table=$('rank-table'), first=$('ranked-first');
  table.hidden=true;first.hidden=true;$('rank-rows').replaceChildren();stateEl.hidden=false;
  updateOnline();
  if(!apiOrigin||!level.revision){stateEl.textContent='Global rankings are not connected yet. You can play and save local progress without an account.';return;}
  stateEl.textContent='Fetching verified rankings…';
  const l=level,epoch=++leaderboardEpoch;
  try{
    const r=await api('/api/leaderboard?levelId='+encodeURIComponent(l.id)+'&revision='+encodeURIComponent(l.revision)+'&category='+encodeURIComponent(category));
    if(epoch!==leaderboardEpoch||!dlg.open||level.id!==l.id)return;
    if(r.levelId!==l.id||r.revision!==l.revision||r.category!==category||!Array.isArray(r.entries))throw Error('invalid board');
    if(resultValid(r.firstSolver)){
      first.textContent='First verified submission: @'+r.firstSolver.login+' · '+globalTime(r.firstSolver.elapsedMs);
      first.append(completionDate(r.firstSolver.completedAt));
      first.hidden=false;
    }
    const rows=r.entries.slice(0,100).filter(e=>resultValid(e)&&Number.isSafeInteger(e.rank)&&e.rank>=1);
    if(!rows.length){stateEl.textContent='No verified scores yet for this puzzle.';return;}
    for(const e of rows){const tr=document.createElement('tr');for(const text of [e.rank,'@'+e.login,globalTime(e.elapsedMs),e.pushes,e.moves]){const td=document.createElement('td');td.textContent=text;tr.append(td);}tr.cells[1].append(completionDate(e.completedAt));$('rank-rows').append(tr);}
    stateEl.hidden=true;table.hidden=false;
  }catch{if(epoch===leaderboardEpoch&&dlg.open)stateEl.textContent='Could not fetch global rankings. Try again when the service is available.';}
}

$('undo-btn').addEventListener('click',undo);$('restart-btn').addEventListener('click',restart);
$('hint-btn').addEventListener('click',hint);$('pause-btn').addEventListener('click',pause);$('resume-btn').addEventListener('click',resume);
$('levels-btn').addEventListener('click',()=>openPicker());$('levels-close').addEventListener('click',()=>closeDialog($('levels-dialog')));
$('pack-select').addEventListener('change',e=>fillLevelGrid(e.target.value));$('daily-btn').addEventListener('click',()=>selectDaily());$('daily-open-btn').addEventListener('click',()=>selectDaily($('daily-date').value));
$('daily-date').value=today();$('settings-btn').addEventListener('click',()=>openDialog($('settings-dialog')));
$('settings-close').addEventListener('click',()=>closeDialog($('settings-dialog')));
$('theme-select').addEventListener('change',e=>{data.settings.theme=e.target.value==='light'?'light':'dark';applySettings();writeData();});
$('timer-toggle').addEventListener('change',e=>{data.settings.timer=e.target.checked;applySettings();writeData();});
$('motion-toggle').addEventListener('change',e=>{data.settings.motion=e.target.checked;applySettings();writeData();});
$('delete-scores-btn').addEventListener('click',()=>{closeDialog($('settings-dialog'));openDialog($('delete-scores-dialog'));});
$('delete-scores-cancel').addEventListener('click',()=>closeDialog($('delete-scores-dialog')));
$('delete-scores-confirm').addEventListener('click',async()=>{
  if(!session.user||!session.token)return;
  const b=$('delete-scores-confirm');b.disabled=true;
  try{
    const r=await api('/api/scores/delete',{method:'POST',auth:true,body:{confirm:true}});
    if(r.removed!==true)throw Error('unconfirmed deletion');
    cancelRanked();closeDialog($('delete-scores-dialog'));notify('Your public scores were removed. Local progress is unchanged.');
  }catch{notify('The service did not confirm removal. Your local progress is unchanged.');}
  finally{b.disabled=false;}
});
$('reset-progress-btn').addEventListener('click',()=>{closeDialog($('settings-dialog'));openDialog($('reset-dialog'));});
$('reset-cancel-btn').addEventListener('click',()=>closeDialog($('reset-dialog')));
$('reset-confirm-btn').addEventListener('click',()=>{closeAll();stopClock();const settings=data.settings;data=defaults();data.settings=settings;openLevel(levels[0],null,{saveOld:false,reset:true});notify('Local puzzle progress reset.');});
$('prev-level-btn').addEventListener('click',()=>{const l=getNeighbor(-1);if(l)openLevel(l);});
$('next-level-btn').addEventListener('click',()=>{const l=getNeighbor(1);if(l&&normalAvailable(l))openLevel(l);});
$('next-btn').addEventListener('click',()=>{const next=getNeighbor(1);closeDialog($('victory-dialog'));if(next&&normalAvailable(next))openLevel(next);else openPicker();});
$('replay-btn').addEventListener('click',restart);$('victory-close').addEventListener('click',()=>closeDialog($('victory-dialog')));
$('account-btn').addEventListener('click',()=>session.user?signOut():beginSignIn());
$('ranking-signin-btn').addEventListener('click',beginSignIn);$('leaderboard-btn').addEventListener('click',openRankings);
$('leaderboard-close').addEventListener('click',()=>closeDialog($('leaderboard-dialog')));$('leaderboard-dialog').addEventListener('close',()=>leaderboardEpoch++);
$('submit-score-btn').addEventListener('click',submitScore);
$('rank-category').addEventListener('change',openRankings);
$('ranked-start-btn').addEventListener('click',()=>startRankedRun());
$('rank-cancel-btn').addEventListener('click',()=>cancelRanked('Ranked run ended. Local progress is saved.'));
document.querySelectorAll('[data-dir]').forEach(b=>b.addEventListener('click',()=>step(b.dataset.dir)));
document.addEventListener('keydown',e=>{
  if(e.metaKey||e.ctrlKey||e.altKey||e.isComposing||modalOpen())return;
  if(['INPUT','SELECT','TEXTAREA'].includes(e.target?.tagName)||e.target?.isContentEditable)return;
  let d=dirs[e.key];
  if(d){e.preventDefault();step(d);}
  else if(!e.repeat&&['u','z','U','Z'].includes(e.key)){e.preventDefault();undo();}
  else if(!e.repeat&&['r','R'].includes(e.key)){e.preventDefault();restart();}
  else if(!e.repeat&&['h','H'].includes(e.key)){e.preventDefault();hint();}
});
const board=$('board');
board.addEventListener('pointerdown',e=>{
  if(e.pointerType==='mouse'||!e.isPrimary||modalOpen()||isPaused())return;
  pointer={id:e.pointerId,x:e.clientX,y:e.clientY};
  try{board.setPointerCapture(e.pointerId);}catch{}
});
board.addEventListener('pointerup',e=>{
  if(pointer?.id!==e.pointerId)return;
  const dx=e.clientX-pointer.x,dy=e.clientY-pointer.y;pointer=null;
  if(Math.max(Math.abs(dx),Math.abs(dy))<18)return;
  step(Math.abs(dx)>=Math.abs(dy)?(dx>0?'R':'L'):(dy>0?'D':'U'));
});
board.addEventListener('pointercancel',()=>pointer=null);board.addEventListener('lostpointercapture',()=>pointer=null);
document.addEventListener('visibilitychange',()=>{if(document.hidden){stopClock();saveAttempt();}else resumeClock();});
window.addEventListener('pagehide',()=>{stopClock();saveAttempt();});
setInterval(()=>{if(state)$('elapsed').textContent=timeText(timeMs());},250);
applySettings();
const starting=byId.get(data.active.levelId)||levels[0];
openLevel(starting,data.active.date,{saveOld:false});
initOnline();
