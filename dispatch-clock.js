import {dailyInfo} from './daily.js';

// A receipt is useful only while a conservative server-time bound remains before midnight.
// The device's calendar clock never selects a board or grants a ranked start.
export function createDispatchClock(now=()=>performance.now()){
 let verified=null;
 function current(){
  if(!verified)return null;
  const passed=Math.max(0,now()-verified.received);
  const remaining=Math.floor(verified.endsAt-verified.serverNow-verified.rtt-passed);
  return remaining>0?{...verified,remaining}:null;
 }
 return {
  clear(){verified=null;},current,
  accept(value,sent,received=now()){
   if(!value||!Number.isSafeInteger(value.serverNow)||!Number.isFinite(sent)||!Number.isFinite(received)||received<sent)return false;
   let expected;try{expected=dailyInfo(value.serverNow);}catch{return false;}
   if(!expected||!['date','levelId','revision','opensAt','endsAt','serverNow','mode'].every(k=>value[k]===expected[k]))return false;
   if(value.endsAt<=value.serverNow||received-sent>=value.endsAt-value.serverNow)return false;
   verified={...expected,received,rtt:received-sent};return true;
  },
  same(level,date){const r=current();return !!r&&r.date===date&&r.levelId===level?.id&&r.revision===level?.revision;}
 };
}
