import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLevel, move, isSolved, cloneState, positionKey } from '../engine.js';

const sample = ['#######', '#@ $ .#', '#     #', '#######'];
const key = positionKey;

test('parses positions and excludes walls and outside padding from floor', () => {
  const s = parseLevel(['  #####', '  #@$ #', '  # . #', '  #####']);
  assert.deepEqual(s.player, {x: 3, y: 1});
  assert(s.crates.has(key(4,1)));
  assert(s.targets.has(key(4,2)));
  assert(s.floor.has(key(3,2)));
  assert(!s.floor.has(key(0,1)));
  assert(!s.floor.has(key(2,1)));
  assert.equal(s.moves, 0);
  assert.equal(s.pushes, 0);
  assert.equal(isSolved(s), false);
});

test('rejects malformed levels including open walls and unequal counts', () => {
  for (const rows of [
    [], ['###', '#@#', '###'],
    ['#####','#@@$#','# . #','#####'],
    ['#####','#@$ #','#   #','#####'],
    ['#####','#@$x#','# . #','#####'],
    ['#####','#@$ #','# .  ','#####'],
    ['#####','#@$ #','# . #','## ##'],
  ]) assert.throws(() => parseLevel(rows));
});

test('ordinary move and push are pure, count only accepted steps and solve', () => {
  const a = parseLevel(sample);
  const b = move(a, 'ArrowRight');
  assert.notEqual(a,b);
  assert.deepEqual(a.player,{x:1,y:1});
  assert.deepEqual(b.player,{x:2,y:1});
  assert.equal(b.moves,1);
  assert.equal(b.pushes,0);
  assert(b.crates.has(key(3,1)));
  const c = move(b, 'R');
  assert(c.crates.has(key(4,1)));
  assert(b.crates.has(key(3,1)));
  assert.equal(c.pushes,1);
  assert.equal(c.moves,2);
  const d = move(c,'R');
  assert(isSolved(d));
  assert.equal(d.moves,3);
  assert.equal(d.pushes,2);
});

test('wall, unknown command and two crates in a row do not move or increment', () => {
  const s = parseLevel(['#######','#@$$..#','#     #','#######']);
  for (const dir of ['L','U','R','bad',null]) assert.equal(move(s,dir),s);
  assert.equal(s.moves,0);
  assert.equal(s.pushes,0);
  assert(!isSolved(s));
});

test('walking away does not pull a crate; cannot push a crate into a wall', () => {
  const s = parseLevel(['######','# @$.#','#    #','######']);
  const left = move(s,'L');
  assert(left.crates.has(key(3,1)));
  assert.equal(left.pushes,0);
  const pushed = move(s,'R');
  assert.equal(move(pushed,'R'),pushed);
  assert.equal(pushed.pushes,1);
});

test('targets survive movement and crate-on-target can move off', () => {
  const a = parseLevel(['######','#@*  #','#    #','######']);
  assert(isSolved(a));
  const b=move(a,'R');
  assert(!isSolved(b));
  assert(b.targets.has(key(2,1)));
  assert(b.crates.has(key(3,1)));
  const c=parseLevel(['######','# +$ #','#    #','######']);
  assert(c.targets.has(key(2,1)));
  assert(c.floor.has(key(2,1)));
  assert(!isSolved(c));
});

test('cloneState isolates mutable collections for independent undo snapshots', () => {
  const s = parseLevel(sample);
  const a = cloneState(s);
  assert.deepEqual(a,s);
  assert.notEqual(a,s);
  a.crates.clear(); a.targets.clear(); a.floor.clear(); a.walls.clear(); a.player.x=99;
  assert.equal(s.crates.size,1);
  assert.equal(s.targets.size,1);
  assert(s.floor.size>0 && s.walls.size>0);
  assert.equal(s.player.x,1);
});
