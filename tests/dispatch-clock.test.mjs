import test from 'node:test';
import assert from 'node:assert/strict';
import {dailyInfo, dailyLevel, legacyDailyLevel, EXPERT_START} from '../daily.js';
import {createDispatchClock} from '../dispatch-clock.js';
import {parseSave,serializeSave,dailyBoardMatches} from '../profile.js';

test('server receipt validates the exact daily, conservative transit deadline and invalidation',()=>{
 let tick=100;const clock=createDispatchClock(()=>tick);const ends=Date.parse('2027-01-01T00:00:00Z');const response=dailyInfo(ends-1000);
 assert.equal(clock.current(),null);
 for(const key of ['levelId','revision','mode','date','opensAt','endsAt'])assert.equal(clock.accept({...response,[key]:'bad'},0),false);
 assert.equal(clock.accept(response,0),true);assert.equal(clock.current().remaining,900);
 assert(clock.same(dailyLevel(response.date),response.date));
 tick+=900;assert.equal(clock.current(),null);assert.equal(clock.accept(response,0),false);
 assert(clock.accept(dailyInfo(ends+1000),tick));clock.clear();assert.equal(clock.current(),null);
});
test('historical and replacement daily boards remain independently exportable with legal routes',async()=>{
 let date=EXPERT_START;let now=dailyLevel(date),legacy=legacyDailyLevel(date);
 for(let i=0;i<30&&now.id===legacy.id;i++){date=new Date(Date.parse(date+'T00:00:00Z')+86400000).toISOString().slice(0,10);now=dailyLevel(date);legacy=legacyDailyLevel(date);}
 assert.notEqual(now.id,legacy.id);assert(dailyBoardMatches(date,now.id));assert(dailyBoardMatches(date,legacy.id));assert(!dailyBoardMatches('not-a-date',now.id));
 const progress={nickname:'',active:{date,levelId:legacy.id},settings:{theme:'dark',timer:true,motion:false},completed:{},daily:{[date]:{levelId:legacy.id,moves:8,pushes:3,ms:200},[date+':'+now.id]:{levelId:now.id,moves:20,pushes:8,ms:300}},runs:{}};
 for(const l of [legacy,now])progress.runs['daily:'+date+':'+l.id]={route:l.solution.slice(0,1),revision:l.revision,ms:100};
 assert.deepEqual(await parseSave(await serializeSave(progress)),progress);
});
