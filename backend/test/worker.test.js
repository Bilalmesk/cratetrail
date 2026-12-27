import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { replay } from '../worker.js';
import { levels } from '../../levels.js';
import { parseLevel, move } from '../../engine.js';
import { createHash, randomBytes } from 'node:crypto';

const FRONT='https://bilalmesk.github.io/cratetrail/', ORIGIN=new URL(FRONT).origin, API='https://ct-test.workers.dev';
const token=()=>randomBytes(32).toString('base64url');
const hash=s=>createHash('sha256').update(s).digest('base64url');
const migration=readFileSync(new URL('../migrations/0001_init.sql',import.meta.url),'utf8');
const level=levels.find(l=>{
  const initial=parseLevel(l.rows);
  return ['U','D','L','R'].some(dir=>{const next=move(initial,dir);return next!==initial&&next.pushes===0;});
});
const inverse={U:'D',D:'U',L:'R',R:'L'};
const direction=['U','D','L','R'].find(dir=>{
 const initial=parseLevel(level.rows), next=move(initial,dir);
 return next!==initial&&next.pushes===0;
});
const longMoves=direction+inverse[direction]+level.solution;
const board={levelId:level.id,revision:level.revision};
function dbAdapter() {
  const sql=new DatabaseSync(':memory:');
  sql.exec('PRAGMA foreign_keys=ON;'+migration);
  const wrap=(query,args=[])=>({
    bind(...values){return wrap(query,values)},
    async first(){return sql.prepare(query).get(...args)||null},
    async run(){return {success:true,meta:sql.prepare(query).run(...args)}},
    async all(){return {success:true,results:sql.prepare(query).all(...args)}},
    rawRun(){const statement=sql.prepare(query);return /^SELECT\b/i.test(query.trim())?{success:true,results:statement.all(...args)}:{success:true,meta:statement.run(...args)}},
  });
  return {sql,db:{prepare:wrap,async batch(stmts){
    sql.exec('BEGIN');try{const result=stmts.map(s=>s.rawRun());sql.exec('COMMIT');return result}
    catch(e){sql.exec('ROLLBACK');throw e}
  }}};
}
function setup(t) {
  const {sql,db}=dbAdapter();
  const env={DB:db,FRONTEND_URL:FRONT,API_ORIGIN:API,GITHUB_CLIENT_ID:'fake-client-id',
    GITHUB_CLIENT_SECRET:'fake-secret-not-a-real-credential',RATE_KEY:'a'.repeat(64)};
  const originalFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=originalFetch;sql.close()});
  let profile={id:101,login:'alice',type:'User',email:'never-return-this@example.invalid'}, scope='', expectedChallenge;
  let exchanges=0, profileReads=0, revocations=0, providerFailure=false;
  globalThis.fetch=async(input,init)=>{
    assert.equal(init.redirect,'error');
    if(input==='https://github.com/login/oauth/access_token'){
      exchanges++;
      assert.equal(init.body.get('client_id'),env.GITHUB_CLIENT_ID);
      assert.equal(init.body.get('client_secret'),env.GITHUB_CLIENT_SECRET);
      assert.equal(init.body.get('redirect_uri'),API+'/auth/callback');
      assert.equal(hash(init.body.get('code_verifier')),expectedChallenge);
      if(providerFailure) return new Response('unavailable',{status:503});
      return Response.json({access_token:'gho_fixture_not_real',token_type:'bearer',scope});
    }
    if(input==='https://api.github.com/user'){
      profileReads++;assert.equal(init.headers.Authorization,'Bearer gho_fixture_not_real');
      return Response.json(profile);
    }
    if(input==='https://api.github.com/applications/fake-client-id/token'){
      revocations++;assert.equal(init.method,'DELETE');
      assert.equal(JSON.parse(init.body).access_token,'gho_fixture_not_real');return new Response(null,{status:204});
    }
    assert.fail('Unexpected outbound fetch: '+input);
  };
  async function call(path,{method='GET',body,bearer,origin=ORIGIN,ip='192.0.2.10',headers={},raw}={}){
    const h=new Headers({...headers,'CF-Connecting-IP':ip});
    if(origin!==null)h.set('Origin',origin);
    if(bearer)h.set('Authorization','Bearer '+bearer);
    if(body!==undefined){h.set('Content-Type','application/json');raw=JSON.stringify(body)}
    return worker.fetch(new Request(API+path,{method,headers:h,body:raw}),env);
  }
  async function begin(verifier=token()){
    const r=await call('/auth/github?challenge='+hash(verifier),{origin:null});
    assert.equal(r.status,303);
    const u=new URL(r.headers.get('Location'));
    assert.equal(u.origin,'https://github.com');assert.equal(u.pathname,'/login/oauth/authorize');
    assert.equal(u.searchParams.get('scope'),'');assert.equal(u.searchParams.get('code_challenge_method'),'S256');
    assert.equal(u.searchParams.get('redirect_uri'),API+'/auth/callback');
    expectedChallenge=u.searchParams.get('code_challenge');
    const state=u.searchParams.get('state');
    assert.equal(sql.prepare('SELECT state_hash FROM oauth_states WHERE state_hash=?').get(hash(state)).state_hash,hash(state));
    return {verifier,state};
  }
  async function callback(state){
    const r=await call('/auth/callback?state='+state+'&code=dummy-code',{origin:null});
    assert.equal(r.status,303);
    const u=new URL(r.headers.get('Location'));assert.equal(u.origin,ORIGIN);assert.equal(u.pathname,'/cratetrail/');
    return new URLSearchParams(u.hash.slice(1));
  }
  async function signIn(id=101,login='alice'){
    profile={id,login,type:'User',email:'private-do-not-return@example.invalid'};
    const {verifier,state}=await begin();
    const ticket=(await callback(state)).get('signin');assert.ok(ticket);
    const r=await call('/api/session/exchange',{method:'POST',body:{ticket,verifier}});
    assert.equal(r.status,200);
    const data=await r.json();assert.deepEqual(data.user,{login});assert.ok(data.token);
    return data.token;
  }
  async function start(bearer,body=board){
    const r=await call('/api/attempts/start',{method:'POST',bearer,body});assert.equal(r.status,201);
    const attempt=await r.json();assert.ok(attempt.startedAt>0);
    assert.equal(attempt.expiresAt-attempt.startedAt,4*3600000);
    return attempt.attemptId;
  }
  function backdate(id,ms){sql.prepare('UPDATE attempts SET started_at=started_at-? WHERE attempt_hash=?').run(ms,hash(id))}
  async function submit(bearer,attemptId,moves=level.solution,patch={}){
    return call('/api/scores',{method:'POST',bearer,body:{...board,attemptId,moves,consent:true,...patch}});
  }
  async function leaderboard(category='moves'){
    const r=await call('/api/leaderboard?'+new URLSearchParams({...board,category}),{origin:null});
    assert.equal(r.status,200);return r.json();
  }
  return {sql,env,call,begin,callback,signIn,start,submit,leaderboard,backdate,setScope:x=>scope=x,
    setFailure:x=>providerFailure=x,setProfile:x=>profile=x,stats:()=>({exchanges,profileReads,revocations})};
}

test('canonical catalog replay accepts legal first wins, rejects malformed, blocked and trailing moves',()=>{
 assert.deepEqual(replay(level,level.solution),{moves:level.solution.length,pushes:level.referencePushes});
 for(const bad of ['',level.solution.toLowerCase(),'U'.repeat(4097),level.solution+'U']){
   assert.throws(()=>replay(level,bad));
 }
 const blocked=['U','D','L','R'].find(d=>{const initial=parseLevel(level.rows);return move(initial,d)===initial});
 if(blocked) assert.throws(()=>replay(level,blocked),/blocked_move/);
 assert.throws(()=>replay(level,level.solution.slice(0,-1)),/not_solved/);
});

test('OAuth uses state, S256, fixed Pages callback, ticket verifier, and single-use exchange',async t=>{
 const f=setup(t);const {verifier,state}=await f.begin();
 let bad=await f.callback(token());assert.equal(bad.get('auth_error'),'signin_failed');
 assert.equal(f.stats().exchanges,0);
 const loc=await f.callback(state), ticket=loc.get('signin');assert.ok(ticket);
 assert.equal((await f.callback(state)).get('auth_error'),'signin_failed');
 assert.deepEqual(f.stats(),{exchanges:1,profileReads:1,revocations:1});
 assert.equal((await f.call('/api/session/exchange',{method:'POST',body:{ticket,verifier:token()}})).status,401);
 const r=await f.call('/api/session/exchange',{method:'POST',body:{ticket,verifier}});assert.equal(r.status,200);
 const session=await r.json();assert.deepEqual(session.user,{login:'alice'});
 assert.equal((await f.call('/api/session/exchange',{method:'POST',body:{ticket,verifier}})).status,401);
 const stored=f.sql.prepare('SELECT * FROM sessions').get();
 assert.equal(stored.token_hash,hash(session.token));assert.equal(Object.values(stored).includes(session.token),false);
 assert.equal(JSON.stringify(session).includes('gho_'),false);
 assert.deepEqual(await (await f.call('/api/session',{bearer:session.token})).json(),{user:{login:'alice'},expiresAt:session.expiresAt});
 assert.equal((await f.call('/api/session',{bearer:session.token,origin:'https://evil.invalid'})).status,403);
 assert.equal((await f.call('/api/session',{bearer:session.token,origin:null})).status,403);
 const logout=await f.call('/api/logout',{method:'POST',bearer:session.token});assert.equal(logout.status,200);
 assert.equal((await f.call('/api/session',{bearer:session.token})).status,401);
 assert.equal(f.sql.prepare('SELECT count(*) AS n FROM players').get().n,0,'no public profile without score consent');
});

test('OAuth broad inherited scopes, expired states and expired tickets never authorize',async t=>{
 const f=setup(t);
 f.setScope('repo');let s=await f.begin();
 assert.equal((await f.callback(s.state)).get('auth_error'),'signin_failed');
 assert.deepEqual(f.stats(),{exchanges:1,profileReads:0,revocations:1});
 f.setScope('');s=await f.begin();f.sql.prepare('UPDATE oauth_states SET expires_at=0').run();
 assert.equal((await f.callback(s.state)).get('auth_error'),'signin_failed');
 assert.equal(f.stats().exchanges,1);
 s=await f.begin();let ticket=(await f.callback(s.state)).get('signin');assert.ok(ticket);
 f.sql.prepare('UPDATE signin_tickets SET expires_at=0').run();
 assert.equal((await f.call('/api/session/exchange',{method:'POST',body:{ticket,verifier:s.verifier}})).status,401);
 assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM sessions').get().n,0);
});

test('origin/preflight, no open redirect or forged request data, body size and scope safeguards',async t=>{
 const f=setup(t);
 assert.equal((await f.call('/auth/github?challenge='+hash(token())+'&returnTo=https://evil.invalid',{origin:null})).status,400);
 assert.equal((await f.call('/auth/github?challenge=short',{origin:null})).status,400);
 assert.equal((await f.call('/api/scores',{method:'OPTIONS',origin:'null'})).status,403);
 let r=await f.call('/api/scores',{method:'OPTIONS',headers:{'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'authorization,content-type'}});
 assert.equal(r.status,204);assert.equal(r.headers.get('Access-Control-Allow-Origin'),ORIGIN);
 assert.equal(r.headers.has('Access-Control-Allow-Credentials'),false);
 r=await f.call('/api/scores',{method:'OPTIONS',headers:{'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'x-evil'}});
 assert.equal(r.status,403);
 const auth=await f.signIn();
 assert.equal((await f.call('/api/attempts/start',{method:'POST',bearer:auth,body:{...board,elapsedMs:1}})).status,400);
 assert.equal((await f.call('/api/attempts/start',{method:'POST',bearer:auth,headers:{'Content-Type':'application/json','Content-Length':'999999'},raw:'{}'})).status,413);
 assert.equal((await f.call('/api/attempts/start',{method:'POST',bearer:auth,headers:{'Content-Type':'application/json'},raw:' '.repeat(9000)})).status,413);
 assert.equal((await f.call('/api/leaderboard?'+new URLSearchParams({...board,category:'toString'}))).status,400);
 assert.equal((await f.call('/api/leaderboard?'+new URLSearchParams({...board,revision:'f'.repeat(64)}))).status,409);
});

test('server replays own attempts; first verified submission, independent best categories and retry snapshots',async t=>{
 const f=setup(t),alice=await f.signIn(101,'alice'),bob=await f.signIn(102,'bob');
 const a=await f.start(alice);f.backdate(a,1000);
 assert.equal((await f.submit(bob,a)).status,404);
 assert.equal((await f.submit(alice,a,longMoves,{consent:false})).status,400);
 assert.equal((await f.submit(alice,a,level.solution+'U')).status,422);
 assert.equal((await f.submit(alice,a,longMoves,{elapsedMs:1})).status,400);
 let r=await f.submit(alice,a,longMoves);assert.equal(r.status,200);
 const first=await r.json();
 assert.equal(first.result.moves,longMoves.length);assert.equal(first.result.pushes,level.referencePushes);
 assert.ok(first.result.elapsedMs>=1000);assert.equal(first.improved,true);
 const b=await f.start(bob);f.backdate(b,60_000);
 r=await f.submit(bob,b);assert.equal(r.status,200);
 const bobResult=await r.json();assert.ok(bobResult.result.elapsedMs>=60000);
 // A wall-clock regression cannot rewrite the first accepted solver.
 f.sql.prepare('UPDATE first_scores SET completed_at=completed_at+1000000 WHERE github_id=101').run();
 const moves=(await f.leaderboard('moves'));assert.equal(moves.entries[0].login,'bob');
 assert.equal(moves.firstSolver.login,'alice');
 const timing=(await f.leaderboard('time'));assert.equal(timing.entries[0].login,'alice');
 assert.deepEqual(Object.keys(timing.entries[0]).sort(),['rank','login','moves','pushes','elapsedMs','completedAt'].sort());
 const push=(await f.leaderboard('pushes'));assert.equal(push.entries[0].login,'bob');
 const a2=await f.start(alice);f.backdate(a2,30_000);
 r=await f.submit(alice,a2);assert.equal(r.status,200);
 assert.equal((await r.json()).improved,true);
 r=await f.submit(alice,a,longMoves);assert.deepEqual(await r.json(),first,'exact retry has original result and best snapshot');
 assert.equal((await f.submit(alice,a,level.solution)).status,409);
 assert.equal(f.sql.prepare("SELECT count(*) n FROM best_scores WHERE github_id=101").get().n,3);
 assert.equal((await f.call('/api/scores/delete',{method:'POST',bearer:alice,body:{confirm:false}})).status,400);
 assert.equal((await f.call('/api/scores/delete',{method:'POST',bearer:alice,body:{confirm:true}})).status,200);
 assert.equal((await f.call('/api/scores/delete',{method:'POST',bearer:alice,body:{confirm:true}})).status,200,'idempotent removal');
 const after=await f.leaderboard();assert.deepEqual(after.entries.map(x=>x.login),['bob']);
 assert.equal(after.firstSolver.login,'bob');
});

test('expired attempts, revoked sessions, rate caps and concurrent single-use mutation',async t=>{
 const f=setup(t),a=await f.signIn();
 const id=await f.start(a);
 const results=await Promise.all([f.submit(a,id),f.submit(a,id)]);assert.ok(results.every(x=>x.status===200));
 assert.deepEqual(await results[0].json(),await results[1].json());
 assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM first_scores').get().n,1);
 const expired=await f.start(a);f.sql.prepare('UPDATE attempts SET expires_at=0 WHERE attempt_hash=?').run(hash(expired));
 assert.equal((await f.submit(a,expired)).status,404);
 for(let i=0;i<18;i++) await f.start(a);
 assert.equal((await f.call('/api/attempts/start',{method:'POST',bearer:a,body:board})).status,429);
 assert.equal((await f.call('/api/logout',{method:'POST',bearer:a})).status,200);
 assert.equal((await f.submit(a,id)).status,401);
});

test('bounded scheduled cleanup removes expired transient rows, not public scores',async t=>{
 const f=setup(t),a=await f.signIn();
 const id=await f.start(a);assert.equal((await f.submit(a,id)).status,200);
 await f.begin();
 f.sql.prepare('UPDATE oauth_states SET expires_at=0').run();
 f.sql.prepare('UPDATE sessions SET expires_at=0').run();
 f.sql.prepare('UPDATE attempts SET expires_at=0').run();
 let task;await worker.scheduled(null,f.env,{waitUntil:p=>{task=p}});await task;
 for(const table of ['oauth_states','sessions','attempts']) assert.equal(f.sql.prepare('SELECT count(*) n FROM '+table).get().n,0);
 assert.equal((await f.leaderboard()).entries.length,1);
});

test('score deletion loses safely to concurrent logout before the atomic batch',async t=>{
 const f=setup(t),a=await f.signIn(),id=await f.start(a);
 assert.equal((await f.submit(a,id)).status,200);
 const batch=f.env.DB.batch.bind(f.env.DB);
 f.env.DB.batch=async statements=>{
   f.sql.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(a));
   return batch(statements);
 };
 assert.equal((await f.call('/api/scores/delete',{method:'POST',bearer:a,body:{confirm:true}})).status,401);
 assert.equal((await f.leaderboard()).entries.length,1);
 assert.equal(f.sql.prepare('SELECT count(*) n FROM attempts').get().n,1);
});
test('provider failure, invalid identity and callback denial never create sessions',async t=>{
 const f=setup(t);
 f.setFailure(true);let s=await f.begin();assert.equal((await f.callback(s.state)).get('auth_error'),'signin_failed');
 f.setFailure(false);f.setProfile({id:0,login:'invalid',type:'User'});
 s=await f.begin();assert.equal((await f.callback(s.state)).get('auth_error'),'signin_failed');
 s=await f.begin();
 const r=await f.call('/auth/callback?state='+s.state+'&error=access_denied&error_description=private',{origin:null});
 assert.equal(new URLSearchParams(new URL(r.headers.get('Location')).hash.slice(1)).get('auth_error'),'signin_failed');
 assert.equal((await f.callback(s.state)).get('auth_error'),'signin_failed');
 assert.equal(f.sql.prepare('SELECT count(*) n FROM signin_tickets').get().n,0);
});


test('rate budget atomically admits both local and global counters or neither',async t=>{
 const f=setup(t),alice=await f.signIn(101,'alice'),bob=await f.signIn(102,'bob');
 await f.start(alice);
 const global=()=>f.sql.prepare("SELECT hits FROM rate_limits WHERE bucket='attempt-start-global'").get().hits;
 f.sql.prepare("UPDATE rate_limits SET hits=20 WHERE bucket='attempt-start' AND subject='101'").run();
 assert.equal(global(),1);
 assert.equal((await f.call('/api/attempts/start',{method:'POST',bearer:alice,body:board})).status,429);
 assert.equal(global(),1,'capped local subject cannot consume shared budget');
 f.sql.prepare("UPDATE rate_limits SET hits=2000 WHERE bucket='attempt-start-global'").run();
 assert.equal((await f.call('/api/attempts/start',{method:'POST',bearer:bob,body:board})).status,429);
 assert.equal(f.sql.prepare("SELECT count(*) n FROM rate_limits WHERE bucket='attempt-start' AND subject='102'").get().n,0,
  'capped global budget creates no new local counter');
});
test('server clock regression fails closed rather than recording negative elapsed time',async t=>{
 const f=setup(t),a=await f.signIn(),id=await f.start(a);
 f.sql.prepare('UPDATE attempts SET started_at=started_at+60000 WHERE attempt_hash=?').run(hash(id));
 assert.equal((await f.submit(a,id)).status,409);
 assert.equal((await f.leaderboard()).entries.length,0);
 assert.equal(f.sql.prepare('SELECT completed_at FROM attempts WHERE attempt_hash=?').get(hash(id)).completed_at,null);
});
