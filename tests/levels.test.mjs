import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLevel, move, isSolved } from '../engine.js';
import { createHash } from 'node:crypto';
import { levels, packs, catalogVersion, catalogRevision, rulesVersion } from '../levels.js';

function boardSignatures(rows) {
  // Ignore the starting player position: two copies of the same walls,
  // targets and crates are not different puzzles just because @ moved.
  let a = rows.map(row => row.replace(/@/g, ' ').replace(/\+/g, '.')
    .padEnd(Math.max(...rows.map(r => r.length)), ' ').split(''));
  const sigs = [];
  for (let i=0;i<4;i++) {
    sigs.push(a.map(row=>row.join('')).join('\n'));
    sigs.push(a.map(row=>[...row].reverse().join('')).join('\n'));
    a = Array.from({length:a[0].length},(_,x)=>a.map(row=>row[x]).reverse());
  }
  return sigs.sort()[0];
}

test('1000 original distinct IDs, six escalating packs and no geometric duplicates', () => {
  assert.equal(levels.length,1000);
  assert.equal(packs.length,6);
  assert.equal(new Set(levels.map(l=>l.id)).size,levels.length);
  assert.equal(new Set(levels.map(l=>boardSignatures(l.rows))).size,levels.length);
  for (const pack of packs) assert.equal(levels.filter(l=>l.pack===pack.id).length,pack.count);
  let previous = 0;
  for (const pack of packs) {
    const records=levels.filter(l=>l.pack===pack.id);
    const pushes=records.map(l=>l.referencePushes).sort((a,b)=>a-b);
    const median=pushes[Math.floor(pushes.length/2)];
    assert(median>=previous,`${pack.name} did not increase difficulty`);
    previous=median;
  }
});

test('every published solution replays through the shipping engine, with no illegal moves', () => {
  for (const l of levels) {
    let state=parseLevel(l.rows);
    assert(!isSolved(state),`${l.id} starts solved`);
    assert(/^[UDLR]+$/.test(l.solution),l.id);
    for (const dir of l.solution) {
      assert(!isSolved(state),l.id+': moves after first win');
      const next=move(state,dir);
      assert.notEqual(next,state,`${l.id}: illegal solution step ${state.moves+1}`);
      state=next;
    }
    assert(isSolved(state),`${l.id} does not solve`);
    assert.equal(state.pushes,l.referencePushes,`${l.id} push count`);
    if (l.optimalPushes != null) assert.equal(state.pushes,l.optimalPushes);
  }
});

test('pack crate counts progress and all records have valid metadata', () => {
  const thresholds=[1,2,3,4,5,6];
  for (let p=0;p<packs.length;p++) for (const l of levels.filter(l=>l.pack===packs[p].id)) {
    const s=parseLevel(l.rows);
    assert(s.crates.size>=thresholds[p],l.id);
    assert(typeof l.id==='string' && typeof l.title==='string' && l.title.length>0);
    assert(Number.isInteger(l.referencePushes) && l.referencePushes>=1);
    assert(Number.isInteger(l.minimumPushBound) && l.minimumPushBound>=1 && l.minimumPushBound<=l.referencePushes);
  }
});

test('stable unique board revisions and exact catalog revision bind the rules and rows', () => {
  const hash=value=>createHash('sha256').update(value,'utf8').digest('hex');
  assert.equal(catalogVersion,'cratetrail-v1');
  assert.equal(rulesVersion,'sokoban-v1');
  for (const l of levels) {
    assert(/^[a-z]+-[0-9]{3}$/.test(l.id),l.id);
    assert.equal(l.revision,hash(rulesVersion+'\n'+JSON.stringify(l.rows)),l.id);
    assert(l.solution.length<=4096,l.id);
  }
  assert.equal(catalogRevision,hash(catalogVersion+'\n'+rulesVersion+'\n'+JSON.stringify(levels.map(l=>[l.id,l.revision]))));
});
