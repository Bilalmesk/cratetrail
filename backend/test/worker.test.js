import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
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
const migrationDir = new URL('../migrations/', import.meta.url);
const upgrades = readdirSync(migrationDir).filter(name=>name.endsWith('.sql') && name!=='0001_init.sql').sort().map(name=>readFileSync(new URL(name,migrationDir),'utf8')).join('\n');
function dbAdapter(upgrade=true) {
  const sql=new DatabaseSync(':memory:');
  sql.exec('PRAGMA foreign_keys=ON;'+migration+(upgrade?upgrades:''));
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
function setup(t,upgrade=true) {
  const {sql,db}=dbAdapter(upgrade);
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

const postGuest=(f,path,body,bearer,more={})=>f.call('/api/guest'+path,{method:'POST',body,bearer,...more});
async function guest(f,nickname,more={}) {
 const r=await postGuest(f,'',nickname===undefined?{}:{nickname},undefined,more);assert.equal(r.status,201);
 const data=await r.json();assert.match(data.token,/^[A-Za-z0-9_-]{43}$/);
 assert.equal(data.user.kind,'guest');assert.ok(data.user.id);
 assert.equal(Object.hasOwn(data,'recoveryCode'),false);return data;
}
const restore=(f,recoveryCode,replacementToken=token())=>postGuest(f,'/restore',{recoveryCode,replacementToken});
const boardPath=(category='moves')=>'/api/leaderboard?'+new URLSearchParams({...board,category});
test('two guests can use one Unicode nickname without GitHub, keeping identities and score changes separate',async t=>{
 const f=setup(t);delete f.env.GITHUB_CLIENT_ID;delete f.env.GITHUB_CLIENT_SECRET;
 const a=await guest(f,'  بِلال 🎮  '),b=await guest(f,'بِلال 🎮'),c=await guest(f);
 assert.notEqual(a.user.id,b.user.id);assert.notEqual(a.token,b.token);assert.equal(a.user.login,'بِلال 🎮');
 assert.equal(c.user.login,'Guest');
 assert.equal((await f.call('/auth/github?challenge='+token(),{origin:null})).status,503);
 assert.equal(f.stats().exchanges,0);assert.deepEqual((await (await f.call('/api/session',{bearer:a.token})).json()).user,a.user);
 const attempt=await f.start(a.token);
 assert.equal((await f.submit(b.token,attempt)).status,404);
 assert.equal((await f.submit(a.token,attempt)).status,200);
 const b2=await f.start(b.token);
 assert.equal((await f.submit(b.token,b2,longMoves)).status,200);
 const rename=await postGuest(f,'/name',{nickname:'  Léo  '},b.token);assert.equal(rename.status,200);
 assert.deepEqual((await rename.json()).user,{...b.user,login:'Léo'});
 const scores=await (await f.call(boardPath(),{bearer:b.token})).json();
 assert.equal(scores.totalPlayers,2);assert.equal(scores.myEntry.rank,2);assert.equal(scores.myEntry.login,'Léo');
 assert.equal(scores.firstSolver.login,a.user.login);
 assert.equal((await f.call('/api/scores/delete',{method:'POST',bearer:b.token,body:{confirm:true}})).status,200);
 assert.equal((await f.leaderboard()).totalPlayers,1);
 assert.equal((await f.call('/api/session',{bearer:b.token})).status,200,'score erasure does not change identity');
});
test('explicit private recovery rotates session atomically and consumes the code only once',async t=>{
 const f=setup(t),a=await guest(f,'one');
 const id=await f.start(a.token);assert.equal((await f.submit(a.token,id)).status,200);
 const issue=async bearer=>{const r=await postGuest(f,'/recovery',{},bearer);assert.equal(r.status,200);return (await r.json()).recoveryCode};
 const old=await issue(a.token),active=await issue(a.token);
 assert.notEqual(active,a.token);assert.notEqual(active,old);
 assert.equal((await restore(f,old)).status,401);
 assert.equal((await restore(f,a.token)).status,401);
 assert.equal((await f.call('/api/session',{bearer:active})).status,401);
 for(const table of ['guest_profiles','sessions']) {
  const dump=JSON.stringify(f.sql.prepare('SELECT * FROM '+table).all());
  for(const secret of [active,old,a.token]) assert.equal(dump.includes(secret),false);
 }
 const responses=await Promise.all([1,2].map(()=>restore(f,active)));
 assert.deepEqual(responses.map(r=>r.status).sort(),[200,401]);
 const fresh=await responses.find(r=>r.status===200).json();
 assert.deepEqual(fresh.user,a.user);assert.notEqual(fresh.token,a.token);assert.equal(Object.hasOwn(fresh,'recoveryCode'),false);
 assert.equal((await f.call('/api/session',{bearer:a.token})).status,401);
 assert.equal((await f.submit(a.token,id)).status,401);
 assert.equal((await restore(f,active)).status,401);
 let scores=await (await f.call(boardPath(),{bearer:fresh.token})).json();assert.equal(scores.myEntry.rank,1);
 assert.equal(JSON.stringify(scores).includes(active),false);
 assert.equal((await f.call('/api/logout',{method:'POST',bearer:fresh.token})).status,200);
 assert.equal((await postGuest(f,'/recovery',{},fresh.token)).status,401);
});
test('guest actions enforce exact origin, bounded names and credentials, and paired write limits',async t=>{
 const f=setup(t);
 for(const bad of ['<b>Hi</b>','a\u0000b','a\u202Eb','😀'.repeat(33),{},42,null]) {
  assert.equal((await postGuest(f,'',{nickname:bad})).status,400);
 }
 assert.equal((await postGuest(f,'',{id:'someone'})).status,400);
 assert.equal((await postGuest(f,'',{},undefined,{origin:null})).status,403);
 assert.equal((await postGuest(f,'',{},undefined,{origin:'https://not-the-game.example'})).status,403);
 assert.equal((await postGuest(f,'/restore?recoveryCode='+token(),{})).status,400);
 const a=await guest(f,undefined,{ip:'192.0.2.22'});
 const recovered=await postGuest(f,'/recovery',{},a.token);assert.equal(recovered.headers.get('Cache-Control'),'no-store');
 assert.equal((await f.call(boardPath(),{origin:null,bearer:a.token})).status,403);
 assert.equal((await f.call(boardPath(),{bearer:token()})).status,401);
 assert.equal((await f.call(boardPath(),{method:'OPTIONS',headers:{'Access-Control-Request-Method':'GET','Access-Control-Request-Headers':'authorization'}})).status,204);
 let limited=false;
 for(let i=0;i<15;i++){const r=await postGuest(f,'',{},undefined,{ip:'192.0.2.23'});if(r.status===429){limited=true;break}assert.equal(r.status,201)}
 assert.equal(limited,true);
 await restore(f,token());
 f.sql.prepare("UPDATE rate_limits SET hits=99999 WHERE bucket='guest-restore'").run();
 assert.equal((await restore(f,token())).status,429);
 f.env.RATE_KEY='';assert.equal((await postGuest(f,'',{})).status,503);
});
test('existing GitHub scores survive forward migration; board includes personal rank outside top 50',async t=>{
 const f=setup(t,false);
 // Recreate the exact pre-upgrade persisted state, including the old atomic trigger.
 f.sql.prepare("INSERT INTO attempts(attempt_hash,github_id,level_id,revision,started_at,expires_at) VALUES('legacy',101,?,?,1,9000)").run(board.levelId,board.revision);
 f.sql.prepare("UPDATE attempts SET completed_at=2,elapsed_ms=1,moves=1,pushes=1,login='legacy' WHERE attempt_hash='legacy'").run();
 const saved=f.sql.prepare('SELECT * FROM best_scores ORDER BY category').all();
 f.sql.exec(upgrades);
 assert.deepEqual(f.sql.prepare('SELECT * FROM best_scores ORDER BY category').all(),saved);
 const a=await guest(f,'legacy');const id=await f.start(a.token);f.backdate(id,30000);assert.equal((await f.submit(a.token,id,longMoves)).status,200);
 for(let i=200;i<250;i++){
  f.sql.prepare('INSERT INTO players VALUES(?,?)').run(i,'player'+i);
  f.sql.prepare("INSERT INTO best_scores VALUES(?,?,'time',?,1,1,2,2)").run(board.levelId,board.revision,i);
 }
 const ranked=await (await f.call(boardPath('time'),{bearer:a.token})).json();
 assert.equal(ranked.totalPlayers,52);assert.equal(ranked.entries.length,50);assert.equal(ranked.myEntry.rank,52);
 assert.equal(ranked.entries.some(e=>e.rank===52),false);assert.equal(ranked.firstSolver.login,'legacy');
 assert.equal((await f.leaderboard('time')).myEntry,null);
});

test('lost restore response is recoverable by the same private receiver but never by another holder',async t=>{
 const f=setup(t),old=await guest(f,'portable');
 const code=(await (await postGuest(f,'/recovery',{},old.token)).json()).recoveryCode;
 const replacement=token();
 // Simulate receiver persisting its intended bearer before the request, then
 // losing the successful response entirely.
 assert.equal((await restore(f,code,replacement)).status,200);
 assert.equal((await f.call('/api/session',{bearer:old.token})).status,401);
 assert.equal((await restore(f,code,token())).status,401);
 const retry=await restore(f,code,replacement);assert.equal(retry.status,200);
 const receipt=await retry.json();assert.equal(receipt.token,replacement);assert.deepEqual(receipt.user,old.user);
 const again=await restore(f,code,replacement);
 assert.deepEqual(await again.json(),receipt,'retry neither rotates the bearer nor extends its expiry');
 const dump=JSON.stringify(f.sql.prepare('SELECT * FROM guest_profiles').all());
 assert.equal(dump.includes(code),false);assert.equal(dump.includes(replacement),false);
 // A very late retry fails, but the receiver already holds the correct bearer.
 f.sql.prepare('UPDATE guest_profiles SET recovery_retry_until=0').run();
 assert.equal((await restore(f,code,replacement)).status,401);
 assert.deepEqual(await (await f.call('/api/session',{bearer:replacement})).json(),
  {user:old.user,expiresAt:receipt.expiresAt});
 const nextCode=(await (await postGuest(f,'/recovery',{},replacement)).json()).recoveryCode;
 const secondToken=token();
 assert.equal((await restore(f,nextCode,secondToken)).status,200);
 assert.equal((await restore(f,code,replacement)).status,401);
 assert.equal((await f.call('/api/session',{bearer:replacement})).status,401);
 await f.call('/api/logout',{method:'POST',bearer:secondToken});
 assert.equal((await restore(f,nextCode,secondToken)).status,401,'a lost response retry cannot undo logout');
});
test('restore rejects a replacement already owned by another account without consuming the private code',async t=>{
 const f=setup(t),a=await guest(f,'A'),b=await guest(f,'B');
 const code=(await (await postGuest(f,'/recovery',{},a.token)).json()).recoveryCode;
 assert.equal((await postGuest(f,'/restore',{recoveryCode:code})).status,400);
 assert.equal((await restore(f,code,code)).status,400);
 assert.equal((await restore(f,code,a.token)).status,401);
 assert.equal((await restore(f,code,b.token)).status,401);
 assert.equal((await f.call('/api/session',{bearer:a.token})).status,200);
 assert.equal((await f.call('/api/session',{bearer:b.token})).status,200);
 const fresh=token(),success=await restore(f,code,fresh);assert.equal(success.status,200);
 assert.deepEqual((await success.json()).user,a.user);
});

test('receipt migration retains existing guest, ranked history and outstanding private code',async t=>{
 const f=setup(t,false);
 f.sql.exec(readFileSync(new URL('../migrations/0002_guests.sql',import.meta.url),'utf8'));
 const old=token(),code=token();
 f.sql.prepare('INSERT INTO guest_profiles(public_id,login,token_hash,expires_at,recovery_hash) VALUES(?,?,?,?,?)')
  .run('pre-receipts-guest','existing',hash(old),Date.now()+3600000,hash('cratetrail-recovery-v1:'+code));
 const id=await f.start(old);assert.equal((await f.submit(old,id)).status,200);
 const before=f.sql.prepare('SELECT * FROM best_scores ORDER BY category').all();
 f.sql.exec(readFileSync(new URL('../migrations/0003_guest_restore_receipts.sql',import.meta.url),'utf8'));
 const fresh=token(),outcomes=await Promise.all([restore(f,code,fresh),restore(f,code,fresh)]);
 assert.deepEqual(outcomes.map(r=>r.status),[200,200]);
 const result=await outcomes[0].json();assert.deepEqual(await outcomes[1].json(),result);
 assert.equal(result.token,fresh);assert.equal(result.user.id,'pre-receipts-guest');
 assert.deepEqual(f.sql.prepare('SELECT * FROM best_scores ORDER BY category').all(),before);
 assert.equal((await f.call('/api/session',{bearer:old})).status,401);
 f.sql.prepare('UPDATE guest_profiles SET recovery_retry_until=0').run();
 let task;await worker.scheduled(null,f.env,{waitUntil:p=>{task=p}});await task;
 assert.equal(f.sql.prepare('SELECT recovery_used_hash FROM guest_profiles').get().recovery_used_hash,null);
 assert.equal((await f.call('/api/session',{bearer:fresh})).status,200);
});

function dailyClock(t,f,initial){
 let wall=initial, dbTime=initial;
 t.mock.method(Date,'now',()=>wall);
 // The real SQL uses SQLite time, not Date.now(). Control the two boundaries independently.
 f.sql.function('julianday',name=>{assert.equal(name,'now');return dbTime/86400000+2440587.5;});
 return {set(ms){wall=dbTime=ms;},setSql(ms){dbTime=ms;}};
}
const firstExpert=Date.UTC(2026,11,30),midnight=firstExpert+86400000;
test('daily reveal trusts server UTC, not an input date; date-locked attempts and boards are isolated',async t=>{
 const f=setup(t), clock=dailyClock(t,f,firstExpert+3600000);
 const info=await f.call('/api/daily',{origin:null});assert.equal(info.status,200);
 const challenge=await info.json();assert.equal(challenge.date,'2026-12-30');assert.equal(challenge.mode,'expert');
 assert.equal(challenge.endsAt,midnight);assert.equal(info.headers.get('Cache-Control'),'no-store');
 assert.equal((await f.call('/api/daily?date=2026-12-31',{origin:null})).status,400);
 const selected=levels.find(l=>l.id===challenge.levelId);
 const regular={levelId:selected.id,revision:selected.revision}, daily={...regular,dailyDate:challenge.date};
 const guest=await (await f.call('/api/guest',{method:'POST',body:{nickname:'Synthetic'}})).json(),bearer=guest.token;
 const begin=body=>f.call('/api/attempts/start',{method:'POST',body,bearer});
 const board=async scope=>{const r=await f.call('/api/leaderboard?'+new URLSearchParams(scope),{origin:null});return [r.status,await r.json()];};
 for(const date of ['2026-12-29','2026-12-31','2026-02-30','',null]){
   assert.equal((await begin({...regular,dailyDate:date})).status,409);
 }
 for(const wrong of [{...daily,levelId:levels[0].id,revision:levels[0].revision},{...daily,dailyDate:'2026-12-31'}]){
   assert.equal((await begin(wrong)).status,409);
   assert.equal((await board(wrong))[0],409);
 }
 const won=async(scope,id,moves=selected.solution)=>f.call('/api/scores',{method:'POST',bearer,body:{...scope,attemptId:id,moves,consent:true}});
 const entered=await begin(daily);assert.equal(entered.status,201);const grant=await entered.json();assert.equal(grant.dailyDate,challenge.date);const receipt=grant.attemptId;
 assert.equal((await won(regular,receipt)).status,404);
 const normal=await (await begin(regular)).json();assert.equal((await won(daily,normal.attemptId)).status,404);
 const finish=await won(daily,receipt);assert.equal(finish.status,200);
 const dailyBoard=(await board(daily))[1];assert.equal(dailyBoard.dailyDate,challenge.date);assert.equal(dailyBoard.totalPlayers,1);assert.equal(dailyBoard.firstSolver.login,'Synthetic');
 assert.equal((await board(regular))[1].totalPlayers,0);
 clock.set(midnight);assert.equal((await begin(daily)).status,409);
 assert.equal((await board(daily))[0],409);
 // A confirmed score can recover its original submission receipt without editing any board.
 assert.equal((await won(daily,receipt)).status,200);assert.equal((await won(daily,receipt,selected.solution+'R')).status,409);
 assert.equal(f.sql.prepare('SELECT COUNT(*) AS n FROM first_scores').get().n,1);
 clock.set(firstExpert+22*86400000+3600000);const repeat=(await (await f.call('/api/daily')).json());
 assert.equal(repeat.levelId,selected.id);
 const repeatBoard=(await board({...regular,dailyDate:repeat.date}))[1];assert.equal(repeatBoard.totalPlayers,0);assert.equal(repeatBoard.firstSolver,null);
});
test('daily start and finish close at the SQL clock boundary, while a pre-cutover ordinary attempt survives',async t=>{
 const f=setup(t),clock=dailyClock(t,f,firstExpert-60000);
 const response=await f.call('/api/guest',{method:'POST',body:{nickname:'Midnight'}});
 const {token:bearer}=await response.json(),classic=levels.find(l=>l.id==='summit-149');
 const normal={levelId:classic.id,revision:classic.revision}, today={...normal,dailyDate:'2026-12-29'};
 const start=scope=>f.call('/api/attempts/start',{method:'POST',bearer,body:scope});
 const submit=(scope,id,sol)=>f.call('/api/scores',{method:'POST',bearer,body:{...scope,attemptId:id,moves:sol,consent:true}});
 const old=await (await start(normal)).json();
 const classicTimed=await (await start(today)).json();assert.equal(classicTimed.expiresAt,firstExpert);
 const finish=await submit(today,classicTimed.attemptId,classic.solution);assert.equal(finish.status,200);
 const oldBoard=await (await f.call('/api/leaderboard?'+new URLSearchParams(normal))).json();assert.equal(oldBoard.totalPlayers,1);
 clock.set(firstExpert+1000);
 assert.equal((await submit(today,old.attemptId,classic.solution)).status,409); // cannot relabel an old ordinary attempt
 assert.equal((await submit(normal,old.attemptId,classic.solution)).status,200);
 const info=await (await f.call('/api/daily')).json(),expert=levels.find(x=>x.id===info.levelId);
 const scoped={levelId:expert.id,revision:expert.revision,dailyDate:info.date};clock.set(midnight-10);
 const beforeClose=await start(scoped);assert.equal(beforeClose.status,201);const attempt=await beforeClose.json();
 assert.equal(attempt.expiresAt,midnight);
 clock.setSql(midnight); // Edge worker admitted the request just before midnight; D1 commits after.
 assert.equal((await start(scoped)).status,409);
 assert.equal((await submit(scoped,attempt.attemptId,expert.solution)).status,409);
 clock.set(midnight);assert.equal((await submit(scoped,attempt.attemptId,expert.solution)).status,404);
 assert.equal(f.sql.prepare('SELECT COUNT(*) AS n FROM first_scores').get().n,1);
});
