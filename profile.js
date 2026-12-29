// Portable saves contain practice history only. Ranking credentials are deliberately separate.
import {levels,catalogRevision} from './levels.js';
import {dailyLevel,legacyDailyLevel} from './daily.js';
import {parseLevel,move,isSolved} from './engine.js';
export const fileLimit=6*1024*1024;
const byId=new Map(levels.map(l=>[l.id,l]));
const ensure=(test,message='This file contains invalid progress.')=>{if(!test)throw new Error(message);};
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const finite=v=>Number.isFinite(v)&&v>=0&&v<=Number.MAX_SAFE_INTEGER;
function keys(o,allowed){ensure(object(o)&&Object.keys(o).length===allowed.length&&allowed.every(k=>Object.hasOwn(o,k)));}
// Match the API's guestName rules; the UI keeps optional blank names as ''.
export function normalizeName(name){
 ensure(typeof name==='string','Use a name with a letter, number or symbol.');
 const n=name.normalize('NFC').trim();
 if(!n)return '';
 ensure([...n].length<=32,'Choose a name up to 32 characters.');
 ensure(!/[<>\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(n)&&/[\p{L}\p{N}\p{S}]/u.test(n),
 'Use a name with a letter, number or symbol; avoid control characters and angle brackets.');
 return n;
}
function dayId(date){
 ensure(typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date));
 const ms=Date.parse(date+'T00:00:00Z');ensure(Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===date);
 return ms;
}
// A previously advertised board is valid for local playback; only the live server day can be ranked.
export function dailyBoardMatches(day,id){
 try{dayId(day);return dailyLevel(day)?.id===id||legacyDailyLevel(day)?.id===id;}catch{return false;}
}
export function dailyScoreMatches(key,id){
 const [day,board,...extra]=String(key).split(':');return !extra.length&&(!board||board===id)&&dailyBoardMatches(day,id);
}
function score(v){ensure(Number.isSafeInteger(v.pushes)&&v.pushes>0&&Number.isSafeInteger(v.moves)&&v.moves>=v.pushes&&v.moves<=30000&&finite(v.ms));return {moves:v.moves,pushes:v.pushes,ms:v.ms};}
function map(v,max){ensure(object(v));const entries=Object.entries(v);ensure(entries.length<=max);return entries;}
export async function serializeSave({nickname='',active,runs,completed,daily,settings}){
 // Whitelist all branches; local data may have originated in older versions.
 const select=(map,read)=>Object.fromEntries(Object.entries(map).map(([key,val])=>[key,read(val,key)]));
 const metrics=({moves,pushes,ms})=>({moves,pushes,ms});
 const progress={nickname,active:{levelId:active.levelId,date:active.date},completed:select(completed,metrics),
 daily:select(daily,v=>({...metrics(v),levelId:v.levelId})),settings:{theme:settings.theme,timer:settings.timer,motion:settings.motion},
 runs:select(runs,({route,ms,revision},key)=>{
  // Historical browser saves did not require a revision. Only bind those
  // local routes to the current catalog after a complete legal replay below.
  const id=key.startsWith('daily:')?key.split(':')[2]:key;
  return {route,ms,revision:revision??byId.get(id)?.revision};
 })};
 const text=JSON.stringify({format:'cratetrail-save',version:1,catalogRevision,progress});ensure(new TextEncoder().encode(text).length<=fileLimit,'This save exceeds the file size limit.');await parseSave(text);return text;
}
export async function parseSave(text){
 ensure(typeof text==='string'&&text.length<=fileLimit&&new TextEncoder().encode(text).length<=fileLimit,'Choose a CrateTrail save smaller than 6 MiB.');
 const e=JSON.parse(text);keys(e,['format','version','catalogRevision','progress']);ensure(e.format==='cratetrail-save'&&e.version===1,'This is not a supported CrateTrail save.');ensure(e.catalogRevision===catalogRevision,'This save uses a different puzzle catalog.');
 const p=e.progress;keys(p,['nickname','active','runs','completed','daily','settings']);const nickname=normalizeName(p.nickname);
 keys(p.active,['levelId','date']);const {levelId,date}=p.active;ensure(byId.has(levelId)&&(date===null||dailyBoardMatches(date,levelId)));
 keys(p.settings,['theme','motion','timer']);ensure(['light','dark'].includes(p.settings.theme)&&typeof p.settings.timer==='boolean'&&typeof p.settings.motion==='boolean');
 const out={nickname,active:{levelId,date},runs:{},completed:{},daily:{},settings:{...p.settings}};
 for(const [id,v] of map(p.completed,levels.length)){ensure(byId.has(id));keys(v,['moves','pushes','ms']);out.completed[id]=score(v);}
 for(const [day,v] of map(p.daily,36525)){keys(v,['levelId','moves','pushes','ms']);ensure(dailyScoreMatches(day,v.levelId));out.daily[day]={...score(v),levelId:v.levelId};}
 let budget=0;
 for(const [key,v] of map(p.runs,160)){
  let level=byId.get(key);if(!level){const a=key.split(':');ensure(a.length===3&&a[0]==='daily'&&dailyBoardMatches(a[1],a[2]));level=byId.get(a[2]);}
  keys(v,['revision','route','ms']);ensure(v.revision===level.revision,'A saved trail uses a different puzzle revision.');
  ensure(finite(v.ms)&&typeof v.route==='string'&&v.route.length<=30000&&/^[UDLR]*$/.test(v.route));
  let state=parseLevel(level.rows);
  for(const direction of v.route){ensure(!isSolved(state),'A route continues after completion.');const next=move(state,direction);ensure(next!==state,'A route includes a blocked move.');state=next;
   if(++budget>=4096){budget=0;await new Promise(r=>setTimeout(r,0));}}
  out.runs[key]={revision:v.revision,route:v.route,ms:v.ms};
 }
 ensure(Object.hasOwn(out.runs,date?'daily:'+date+':'+levelId:levelId),'The active trail is missing from the save.');return out;
}
