import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {levels} from '../levels.js';
import {parseLevel,move,isSolved} from '../engine.js';
import {dailyLevel,legacyDailyLevel,dailyInfo,utcDate} from '../daily.js';

const day=86400000, cut=Date.UTC(2026,11,30);
test('UTC rollover preserves the published board and archived classic identity',()=>{
 assert.equal(dailyLevel('2026-12-28').id,'summit-148');
 assert.equal(dailyLevel('2026-12-29').id,'summit-149');
 assert.equal(legacyDailyLevel('2026-12-30').id,'summit-150');
 assert.equal(dailyLevel('2026-12-30').id,'master-162');
 for(const bad of ['',null,20261229,'2026-2-29','2027-02-29','2026-12-28T23:00:00Z']){
   assert.equal(dailyLevel(bad),null);assert.equal(legacyDailyLevel(bad),null);
 }
 for(const stamp of [Date.UTC(1969,11,31),Date.UTC(2000,1,29),cut-1,cut]){
   const x=dailyInfo(stamp), l=dailyLevel(utcDate(stamp));
   assert.equal(x.levelId,l.id);assert.equal(x.revision,l.revision);
   assert.equal(x.opensAt,Math.floor(stamp/day)*day);assert.equal(x.endsAt,x.opensAt+day);
   assert.equal(x.serverNow,stamp);assert.equal(x.mode,stamp<cut?'classic':'expert');
 }
});
// A lower bound independent of the generator: reverse-search each target with
// all other boxes removed, paying one per push and requiring a standing square.
// The least-cost one-to-one assignment is no harder than the real puzzle.
function pushLowerBound({floor,crates,targets}) {
 const start=[...crates], costs=[...targets].map(goal=>{
   const q=[goal],dist=new Map([[goal,0]]);
   for(let i=0;i<q.length;i++){
     const here=q[i],[x,y]=here.split(',').map(Number);
     for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]){
       const prev=(x-dx)+','+(y-dy), stand=(x-2*dx)+','+(y-2*dy);
       if(!dist.has(prev)&&floor.has(prev)&&floor.has(stand)){dist.set(prev,dist.get(here)+1);q.push(prev);}
     }
   }
   return start.map(box=>dist.get(box)??Infinity);
 });
 const unused=(1<<start.length)-1;
 function assign(target,mask){
   if(!mask)return 0;
   let min=Infinity;
   for(let i=0;i<start.length;i++)if(mask&(1<<i))min=Math.min(min,costs[target][i]+assign(target+1,mask^(1<<i)));
   return min;
 }
 return assign(0,unused);
}
test('every expert board is distinct, solved and from the proven high end of the catalog',()=>{
 const seen=new Set(), cycle=22;let hardest=0;
 for(let i=0;i<cycle;i++){
   const l=dailyLevel(utcDate(cut+day*i));
   assert(!seen.has(l.id));seen.add(l.id);assert.equal(l.pack,'master');assert(levels.includes(l));
   assert.equal(dailyLevel(utcDate(cut+day*(cycle+i))).id,l.id);
   const s0=parseLevel(l.rows);assert.equal(s0.crates.size,6);
   assert(l.optimalPushes>=40);assert.equal(pushLowerBound(s0),l.optimalPushes,l.id+': independent lower bound equals legal solution push count');assert(l.solution.length>=120);
   let s=s0,switches=0,last=null;
   for(const direction of l.solution){
     assert(!isSolved(s));const n=move(s,direction);assert.notEqual(n,s);
     if(s.pushes!==n.pushes){
       const from=[...s.crates].find(x=>!n.crates.has(x)),to=[...n.crates].find(x=>!s.crates.has(x));
       if(last!==null&&from!==last) switches++;last=to;
     }
     s=n;
   }
   assert(isSolved(s));assert.equal(s.pushes,l.optimalPushes);
   assert(switches>=10);hardest=Math.max(hardest,l.optimalPushes);
 }
 assert.equal(hardest,53);
 const digest=createHash('sha256').update([...seen].join(',')).digest('hex');
 // A change to a shipped day would invalidate saves and change a competition midstream.
 assert.equal(digest,'f719cb66a9551a90ec01ba9ec7253cf9fa5201da11471e7291ab4695cd2a848f');
});
