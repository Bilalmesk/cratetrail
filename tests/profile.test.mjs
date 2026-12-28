import test from 'node:test';
import assert from 'node:assert/strict';
import {levels,catalogRevision} from '../levels.js';
import {serializeSave,parseSave,fileLimit,normalizeName} from '../profile.js';
const l=levels[1], key=l.id;
const data=()=>({nickname:'ريم',active:{levelId:key,date:null},runs:{[key]:{revision:l.revision,route:l.solution.slice(0,1),ms:1234}},completed:{[levels[0].id]:{moves:1,pushes:1,ms:100}},daily:{},settings:{theme:'light',motion:true,timer:false}});
test('portable save covers route, time, settings, nickname, local bests, does not export secrets',async()=>{
 const d=data(), serialized=await serializeSave({...d,token:'DO-NOT-EXPORT',recoveryCode:'DO-NOT-EXPORT'});assert(!serialized.includes('DO-NOT-EXPORT'));assert.deepEqual(await parseSave(serialized),d);
});
test('invalid save is rejected, never repaired by clipping or dropping fields',async()=>{
 const cases=[d=>{d.runs[key].route='Z';},d=>{d.runs[key].route=l.solution+'U';},d=>{d.runs[key].revision='old';},d=>{delete d.runs[key];},d=>{d.completed.bad={moves:0,pushes:0,ms:1};},d=>{d.runs[key].ms=-1;},d=>{d.runs[key].route='R'.repeat(30001);},d=>{d.settings.theme='???';},d=>{d.active.date='2026-02-30';},d=>{d.nickname='A\u202eB';}];
 for(const corrupt of cases){const envelope=JSON.parse(await serializeSave(data()));corrupt(envelope.progress);await assert.rejects(parseSave(JSON.stringify(envelope)));}
});
test('bounds, format, and catalog revisions fail closed',async()=>{for(const s of ['', 'x'.repeat(fileLimit+1), '{}'])await assert.rejects(parseSave(s));const e=JSON.parse(await serializeSave(data()));assert.equal(e.catalogRevision,catalogRevision);e.catalogRevision='old';await assert.rejects(parseSave(JSON.stringify(e)));});
test('nickname supports scripts, bounded length, no directional controls or markup',()=>{assert.equal(normalizeName('  سمير  '),'سمير');assert.equal(normalizeName('e\u0301'),'é');for(const n of ['<b>','A\u202eB','a'.repeat(33)])assert.throws(()=>normalizeName(n));});

test('frontend nickname rule matches guest API Unicode contract',()=>{
 const examples=['👨‍👩‍👧‍👦','می‌روم','日本語','💚','— A —','\u00a0','\nGuest\n'];
 for(const n of examples)assert.equal(normalizeName(n),n.normalize('NFC').trim());
 for(const n of ['..','—','\u200d','\uD800','A\u2028B','A\u2029B','A\u2066B','A\u0000B'])assert.throws(()=>normalizeName(n));
});
test('older local routes without revision export with validated current revisions, preserving inactive runs',async()=>{
 const legacy=data(), first=levels[0], day='1972-09-28', daily='daily:'+day+':'+key;
 legacy.runs[first.id]={ms:366,route:first.solution};
 legacy.runs[daily]={ms:597,route:l.solution.slice(0,1),revision:null};
 const prior=JSON.stringify(legacy);
 const parsed=await parseSave(await serializeSave(legacy));
 assert.deepEqual(parsed.runs[first.id],{...legacy.runs[first.id],revision:first.revision});
 assert.deepEqual(parsed.runs[daily],{...legacy.runs[daily],revision:l.revision});
 assert.equal(JSON.stringify(legacy),prior,'export does not mutate existing local progress');
 for(const corrupt of [{route:first.solution+'R',ms:1},{route:'L',ms:1},{route:first.solution,ms:1,revision:'stale'}]){
  legacy.runs[first.id]=corrupt;await assert.rejects(async()=>serializeSave(legacy));
 }
});
