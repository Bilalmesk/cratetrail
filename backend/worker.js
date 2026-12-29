import { levels } from '../levels.js';
import { dailyInfo, dailyLevel, utcDate, EXPERT_START } from '../daily.js';
import { parseLevel, move, isSolved } from '../engine.js';

const BY_ID = new Map(levels.map(level => [level.id, level]));
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SESSION_MS = 12 * HOUR;
const GUEST_SESSION_MS = 365 * DAY;
const GUEST_RESTORE_RETRY_MS = 10 * MINUTE;
const ATTEMPT_MS = 4 * HOUR;
const RETRY_MS = DAY;
const MAX_MOVES = 4096;
const MAX_BODY = 8192;
const NOW = "CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER)";
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const REVISION = /^[a-f0-9]{64}$/;
const ORDERINGS = Object.freeze({
  moves: 's.moves,s.pushes,s.elapsed_ms,s.completed_at,s.github_id',
  pushes: 's.pushes,s.moves,s.elapsed_ms,s.completed_at,s.github_id',
  time: 's.elapsed_ms,s.moves,s.pushes,s.completed_at,s.github_id',
});
const encoder = new TextEncoder();
class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
const fail = (status, code) => { throw new HttpError(status, code); };
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const randomToken = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
const hash = async text => b64url(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
const validToken = value => typeof value === 'string' && TOKEN.test(value);
const validRevision = value => typeof value === 'string' && REVISION.test(value);
const readyUrl = value => {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    fail(503, 'not_configured');
  }
  return url;
};
function config(env) {
  const page = readyUrl(env.FRONTEND_URL);
  const api = readyUrl(env.API_ORIGIN);
  if (api.pathname !== '/' || (page.pathname === '/') || !page.pathname.endsWith('/') ||
      typeof env.RATE_KEY !== 'string' || env.RATE_KEY.length < 32 || !env.DB) {
    fail(503, 'not_configured');
  }
  return { page, api, origin: page.origin, callback: new URL('/auth/callback', api).href };
}
function requireOAuth(env) {
  if(typeof env.GITHUB_CLIENT_ID!=='string'||!/^[A-Za-z0-9_.-]{4,128}$/.test(env.GITHUB_CLIENT_ID)||
     typeof env.GITHUB_CLIENT_SECRET!=='string'||env.GITHUB_CLIENT_SECRET.length<16) fail(503,'github_not_configured');
}
function headers(origin) {
  const h = new Headers({
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'X-Frame-Options': 'DENY', 'Vary': 'Origin',
  });
  if (origin) h.set('Access-Control-Allow-Origin', origin);
  // No Access-Control-Allow-Credentials: these APIs never use cookies.
  return h;
}
function json(value, status=200, origin, extra={}) {
  const h = headers(origin);
  h.set('Content-Type','application/json; charset=utf-8');
  for (const [k,v] of Object.entries(extra)) h.set(k,v);
  return new Response(JSON.stringify(value), { status, headers:h });
}
function redirect(url) {
  const h = headers();
  h.set('Location',url);
  return new Response(null, {status:303,headers:h});
}
function returnPage(ctx, values) {
  const url = new URL(ctx.page);
  url.hash = new URLSearchParams(values).toString();
  return redirect(url.href);
}
async function bodyText(message, max=MAX_BODY) {
  const length = message.headers.get('Content-Length');
  if (length != null && (!/^\d+$/.test(length) || Number(length)>max)) fail(413,'body_too_large');
  if (!message.body) return '';
  const reader = message.body.getReader();
  const decoder = new TextDecoder('utf-8',{fatal:true});
  let size=0, text='';
  try {
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size>max) { await reader.cancel(); fail(413,'body_too_large'); }
      text += decoder.decode(value,{stream:true});
    }
    return text+decoder.decode();
  } catch(e) {
    if (e instanceof HttpError) throw e;
    fail(400,'invalid_body');
  } finally { reader.releaseLock(); }
}
async function requestJson(request, keys, max=MAX_BODY, optional=[]) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('Content-Type')||'')) {
    fail(415,'json_required');
  }
  let body;
  try { body=JSON.parse(await bodyText(request,max)); }
  catch(e) { if(e instanceof HttpError) throw e; fail(400,'invalid_json'); }
  if (!body || Object.getPrototypeOf(body)!==Object.prototype ||
      Object.keys(body).some(k=>!keys.includes(k)&&!optional.includes(k)) || keys.some(k=>!Object.hasOwn(body,k))) fail(400,'invalid_fields');
  return body;
}
function query(url, required, optional=[]) {
  for(const key of url.searchParams.keys()) {
    if ((!required.includes(key)&&!optional.includes(key))||url.searchParams.getAll(key).length!==1) fail(400,'invalid_query');
  }
  for(const key of required) if(!url.searchParams.has(key)) fail(400,'invalid_query');
  return url.searchParams;
}
function getLevel(levelId, revision) {
  const level = typeof levelId==='string' && levelId.length<=64 && BY_ID.get(levelId);
  if(!level) fail(404,'unknown_level');
  if(!validRevision(revision)||level.revision!==revision) fail(409,'catalog_changed');
  return level;
}
export function replay(level, sequence) {
  if(typeof sequence!=='string'||sequence.length<1||sequence.length>MAX_MOVES||!/^[UDLR]+$/.test(sequence)) fail(400,'invalid_moves');
  let state=parseLevel(level.rows);
  for(const dir of sequence) {
    if(isSolved(state)) fail(422,'moves_after_win');
    const next=move(state,dir);
    if(next===state) fail(422,'blocked_move');
    state=next;
  }
  if(!isSolved(state)) fail(422,'not_solved');
  return {moves:state.moves,pushes:state.pushes};
}
const stmt=(env,sql,...args)=>env.DB.prepare(sql).bind(...args);
const first=(env,sql,...args)=>stmt(env,sql,...args).first();
async function ratePair(env,bucket,subject,localLimit,globalLimit,windowMs=10*MINUTE) {
  // A single SQL statement admits both counters or neither. Exhausted local
  // callers cannot burn the shared daily budget; an exhausted shared budget
  // cannot force a D1 write for every new subject. Fixed windows are global
  // across isolates through D1, not process-memory.
  const now=Date.now(), local=now-now%windowMs, daily=now-now%DAY;
  const result=await stmt(env,`WITH proposed(bucket,subject,window_at,expires_at,ceiling) AS (
      VALUES(?,?,?,?,?),(?,?,?,?,?)
    ), admitted AS MATERIALIZED (
      SELECT 1 WHERE NOT EXISTS(
        SELECT 1 FROM proposed p JOIN rate_limits r
          ON r.bucket=p.bucket AND r.subject=p.subject AND r.window_at=p.window_at
        WHERE r.hits>=p.ceiling)
    )
    INSERT INTO rate_limits(bucket,subject,window_at,hits,expires_at)
      SELECT p.bucket,p.subject,p.window_at,1,p.expires_at FROM proposed p,admitted WHERE 1
    ON CONFLICT(bucket,subject,window_at) DO UPDATE SET hits=hits+1
    RETURNING hits`,bucket,subject,local,local+windowMs,localLimit,
      bucket+'-global','global',daily,daily+DAY,globalLimit).all();
  if(result.results.length!==2) fail(429,'rate_limited');
}
async function ipSubject(request,env) {
  const ip=(request.headers.get('CF-Connecting-IP')||'unknown').slice(0,128);
  const key=await crypto.subtle.importKey('raw',encoder.encode(env.RATE_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return b64url(await crypto.subtle.sign('HMAC',key,encoder.encode('cratetrail-rate-v1:'+ip)));
}
async function authRate(request,env,bucket,limit) {
  await ratePair(env,bucket,await ipSubject(request,env),limit,300);
}
// Public reads are indexed and capped at 50 entries. This additional,
// approximate isolate-local throttle avoids a D1 write for every public read.
const publicWindows=new Map();
async function publicRate(request,env) {
  const key=await ipSubject(request,env), stamp=Math.floor(Date.now()/MINUTE);
  const entry=publicWindows.get(key);
  if(entry&&entry.stamp===stamp&&entry.count>=60) fail(429,'rate_limited');
  if(!entry&&publicWindows.size>=2048) publicWindows.delete(publicWindows.keys().next().value);
  publicWindows.set(key,{stamp,count:entry?.stamp===stamp?entry.count+1:1});
}
async function authStart(request,url,ctx,env) {
  const challenge=query(url,['challenge']).get('challenge');
  if(!validToken(challenge)) fail(400,'invalid_challenge');
  await authRate(request,env,'auth-start',12);
  const state=randomToken(), verifier=randomToken();
  await stmt(env,'INSERT INTO oauth_states(state_hash,browser_challenge,provider_verifier,expires_at) VALUES(?,?,?,?)',
    await hash(state),challenge,verifier,Date.now()+10*MINUTE).run();
  const target=new URL('https://github.com/login/oauth/authorize');
  target.search=new URLSearchParams({client_id:env.GITHUB_CLIENT_ID,redirect_uri:ctx.callback,scope:'',
    state,code_challenge:await hash(verifier),code_challenge_method:'S256'}).toString();
  return redirect(target.href);
}
const providerHeaders = {
  'Accept':'application/vnd.github+json','User-Agent':'CrateTrail-Game','X-GitHub-Api-Version':'2026-03-10',
};
async function providerJson(url,init={}) {
  const response=await fetch(url,{...init,redirect:'error',signal:AbortSignal.timeout(10_000)});
  if(!response.ok) fail(502,'provider_unavailable');
  try { return JSON.parse(await bodyText(response,65536)); }
  catch { fail(502,'provider_unavailable'); }
}
async function discardProviderToken(env,token) {
  // Revoke only this just-used app token, not the user's authorizations or
  // other tokens. A failed cleanup never places it in our storage or logs.
  try {
    await fetch('https://api.github.com/applications/'+encodeURIComponent(env.GITHUB_CLIENT_ID)+'/token',{
      method:'DELETE',redirect:'error',signal:AbortSignal.timeout(10_000),
      headers:{...providerHeaders,'Content-Type':'application/json',
        'Authorization':'Basic '+btoa(env.GITHUB_CLIENT_ID+':'+env.GITHUB_CLIENT_SECRET)},
      body:JSON.stringify({access_token:token}),
    });
  } catch { /* Provider outage; no credential is retained. */ }
}
async function authCallback(request,url,ctx,env) {
  try {
    const params=query(url,['state'],['code','error','error_description','error_uri']);
    if(!validToken(params.get('state'))) fail(400,'invalid_state');
    await authRate(request,env,'auth-callback',20);
    // Consume even a denied authorization; parallel callbacks cannot exchange it twice.
    const state=await first(env,'DELETE FROM oauth_states WHERE state_hash=? AND expires_at>? RETURNING browser_challenge,provider_verifier',
      await hash(params.get('state')),Date.now());
    const code=params.get('code');
    if(!state||params.has('error')||!code||code.length>512||!/^[A-Za-z0-9_-]+$/.test(code)) fail(400,'invalid_callback');
    const tokenResponse=await providerJson('https://github.com/login/oauth/access_token',{
      method:'POST',headers:{'Accept':'application/json','Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({client_id:env.GITHUB_CLIENT_ID,client_secret:env.GITHUB_CLIENT_SECRET,
        code,redirect_uri:ctx.callback,code_verifier:state.provider_verifier}),
    });
    const access=tokenResponse?.access_token;
    if(typeof access!=='string'||access.length>512||!/^[A-Za-z0-9_]+$/.test(access)) fail(502,'invalid_provider_token');
    let identity;
    try {
      // GitHub can inherit a previous app grant when no scope is requested.
      // Never read a profile using a token with broader scope.
      if(tokenResponse.scope!==''||String(tokenResponse.token_type).toLowerCase()!=='bearer') fail(403,'unexpected_scope');
      identity=await providerJson('https://api.github.com/user',{headers:{...providerHeaders,Authorization:'Bearer '+access}});
    } finally { await discardProviderToken(env,access); }
    if(identity?.type!=='User'||!Number.isSafeInteger(identity.id)||identity.id<=0||
        typeof identity.login!=='string'||!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(identity.login)) fail(502,'invalid_identity');
    const ticket=randomToken();
    await stmt(env,'INSERT INTO signin_tickets(ticket_hash,browser_challenge,github_id,login,expires_at) VALUES(?,?,?,?,?)',
      await hash(ticket),state.browser_challenge,identity.id,identity.login,Date.now()+2*MINUTE).run();
    return returnPage(ctx,{signin:ticket});
  } catch { return returnPage(ctx,{auth_error:'signin_failed'}); }
}
async function exchange(request,ctx,env) {
  const {ticket,verifier}=await requestJson(request,['ticket','verifier'],512);
  if(!validToken(ticket)||!validToken(verifier)) fail(400,'invalid_ticket');
  await authRate(request,env,'exchange',20);
  const identity=await first(env,`DELETE FROM signin_tickets WHERE ticket_hash=? AND browser_challenge=?
      AND expires_at>? RETURNING github_id,login`,await hash(ticket),await hash(verifier),Date.now());
  if(!identity) fail(401,'invalid_ticket');
  const token=randomToken(), expiresAt=Date.now()+SESSION_MS;
  await stmt(env,'INSERT INTO sessions(token_hash,github_id,login,expires_at) VALUES(?,?,?,?)',
    await hash(token),identity.github_id,identity.login,expiresAt).run();
  return json({token,expiresAt,user:{login:identity.login}},200,ctx.origin);
}
async function session(request,env) {
  const token=request.headers.get('Authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if(!token) fail(401,'sign_in_required');
  const tokenHash=await hash(token);
  const row=await first(env,`SELECT s.github_id,s.login,s.expires_at,g.public_id
    FROM sessions s LEFT JOIN guest_profiles g ON g.id=-s.github_id
    WHERE s.token_hash=? AND s.expires_at>?`,tokenHash,Date.now());
  if(!row) fail(401,'sign_in_required');
  return {...row,tokenHash};
}
const guestUser=row=>({id:row.public_id,login:row.login,kind:'guest'});
function guestName(nickname) {
  if(nickname===undefined) return 'Guest';
  if(typeof nickname!=='string') fail(400,'invalid_nickname');
  const name=nickname.normalize('NFC').trim();
  if(!name) return 'Guest';
  if([...name].length>32 || /[<>\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(name) ||
     !/[\p{L}\p{N}\p{S}]/u.test(name)) fail(400,'invalid_nickname');
  return name;
}
const guestSessionPayload=(row,token)=>({token,expiresAt:row.expires_at,user:guestUser(row)});
async function createGuest(request,ctx,env) {
  const {nickname}=await requestJson(request,[],512,['nickname']), login=guestName(nickname);
  await authRate(request,env,'guest-create',8);
  const token=randomToken();
  const row=await first(env,`INSERT INTO guest_profiles(public_id,login,token_hash,expires_at) VALUES(?,?,?,${NOW}+?)
    RETURNING public_id,login,expires_at`,crypto.randomUUID(),login,await hash(token),GUEST_SESSION_MS);
  return json(guestSessionPayload(row,token),201,ctx.origin);
}
async function guestSession(request,env) {
  const user=await session(request,env);
  if(!user.public_id) fail(403,'guest_required');
  return user;
}
const signedGuest=`token_hash=? AND EXISTS (SELECT 1 FROM sessions s
  WHERE s.token_hash=guest_profiles.token_hash AND s.github_id=-guest_profiles.id AND s.expires_at>${NOW})`;
async function renameGuest(request,ctx,env) {
  const user=await guestSession(request,env);
  const name=guestName((await requestJson(request,['nickname'],512)).nickname);
  await ratePair(env,'guest-name',String(user.github_id),10,300);
  const row=await first(env,`UPDATE guest_profiles SET login=? WHERE ${signedGuest} RETURNING public_id,login`,name,user.tokenHash);
  if(!row) fail(401,'sign_in_required');
  return json({user:guestUser(row)},200,ctx.origin);
}
// Domain-separate recovery authority from sessions; neither can substitute for the other.
const recoveryHash=code=>hash('cratetrail-recovery-v1:'+code);
async function issueRecovery(request,ctx,env) {
  const user=await guestSession(request,env);
  await requestJson(request,[],128);
  await ratePair(env,'guest-recovery',String(user.github_id),12,300);
  const recoveryCode=randomToken();
  const row=await first(env,`UPDATE guest_profiles SET recovery_hash=?,recovery_used_hash=NULL,recovery_retry_until=NULL
    WHERE ${signedGuest} RETURNING id`,
    await recoveryHash(recoveryCode),user.tokenHash);
  if(!row) fail(401,'sign_in_required');
  return json({recoveryCode},200,ctx.origin);
}
async function restoreGuest(request,ctx,env) {
  const {recoveryCode,replacementToken}=await requestJson(request,['recoveryCode','replacementToken'],256);
  if(!validToken(recoveryCode)||!validToken(replacementToken)||recoveryCode===replacementToken) fail(400,'invalid_recovery');
  await authRate(request,env,'guest-restore',12);
  // The receiver creates and durably retains its own fresh random bearer
  // before sending. That bearer doubles as the private retry proof, so
  // even a lost response cannot strand a successfully transferred guest.
  const tokenHash=await hash(replacementToken), usedHash=await recoveryHash(recoveryCode);
  // Consuming the code, revoking the prior bearer, and issuing the replacement
  // share one SQLite write transaction (see guest_restore trigger).
  let row=await first(env,`UPDATE guest_profiles SET token_hash=?,expires_at=${NOW}+?,
      recovery_hash=NULL,recovery_used_hash=?,recovery_retry_until=${NOW}+?
    WHERE recovery_hash=? AND NOT EXISTS(SELECT 1 FROM guest_profiles existing WHERE existing.token_hash=?)
      AND NOT EXISTS(SELECT 1 FROM sessions WHERE token_hash=?)
    RETURNING public_id,login,expires_at`,tokenHash,GUEST_SESSION_MS,usedHash,GUEST_RESTORE_RETRY_MS,
    usedHash,tokenHash,tokenHash);
  // A consumed code has no power by itself. Only the same receiver's
  // still-active private bearer, within the receipt lifetime, can retry.
  // Neither retries nor late session checks rotate or extend the session.
  if(!row) row=await first(env,`SELECT public_id,login,expires_at FROM guest_profiles
    WHERE ${signedGuest} AND recovery_used_hash=? AND recovery_retry_until>${NOW}`,tokenHash,usedHash);
  if(!row) fail(401,'invalid_recovery');
  return json(guestSessionPayload(row,replacementToken),200,ctx.origin);
}
const publicScore=row=>({login:row.login,moves:row.moves,pushes:row.pushes,elapsedMs:row.elapsed_ms,completedAt:row.completed_at});
const resultFor=row=>({result:publicScore(row),best:{login:row.login,moves:row.best_moves,pushes:row.best_pushes,elapsedMs:row.best_elapsed_ms,completedAt:row.best_completed_at},improved:row.improved===1});
// Keep ordinary/legacy leaderboard keys intact. A new daily edition gets its
// own internal score key, so collection practice and later repetitions never
// share a podium. Incoming level IDs still pass the catalog allowlist.
function rankingScope(levelId,dailyDate,requireToday=true) {
  if(dailyDate===undefined) return {key:levelId};
  if(dailyLevel(dailyDate)?.id!==levelId || (requireToday && utcDate()!==dailyDate)) fail(409,'daily_closed');
  const opensAt=Date.parse(dailyDate+'T00:00:00Z');
  return {key:dailyDate<EXPERT_START?levelId:'daily:'+dailyDate+':'+levelId, opensAt,endsAt:opensAt+DAY,dailyDate};
}
async function startAttempt(request,ctx,env) {
  const user=await session(request,env);
  const {levelId,revision,dailyDate}=await requestJson(request,['levelId','revision'],512,['dailyDate']);
  getLevel(levelId,revision);
  const scope=rankingScope(levelId,dailyDate);
  await ratePair(env,'attempt-start',String(user.github_id),20,2000);
  const attemptId=randomToken();
  // D1 can receive this statement after midnight even if the Worker admitted
  // the HTTP request before it. Use the same SQL clock for admission and expiry.
  const daily=dailyDate!==undefined;
  const deadline=daily?`min(${NOW}+?,?)`:`${NOW}+?`;
  const open=daily?` AND ${NOW}>=? AND ${NOW}<?`:'';
  const row=await first(env,`INSERT INTO attempts(attempt_hash,github_id,level_id,revision,started_at,expires_at)
    SELECT ?,github_id,?,?,${NOW},${deadline} FROM sessions WHERE token_hash=? AND expires_at>${NOW}${open}
    RETURNING started_at,expires_at`,await hash(attemptId),scope.key,revision,ATTEMPT_MS,...(daily?[scope.endsAt]:[]),
    user.tokenHash,...(daily?[scope.opensAt,scope.endsAt]:[]));
  if(!row) {
    if(daily){await session(request,env);fail(409,'daily_closed');}
    fail(401,'sign_in_required');
  }
  return json({attemptId,startedAt:row.started_at,expiresAt:row.expires_at,...(daily?{dailyDate}:{})},201,ctx.origin);
}
async function submit(request,ctx,env) {
  const user=await session(request,env);
  const {levelId,revision,attemptId,moves,consent,dailyDate}=await requestJson(request,['levelId','revision','attemptId','moves','consent'],MAX_BODY,['dailyDate']);
  const level=getLevel(levelId,revision), scope=rankingScope(levelId,dailyDate,false);
  if(consent!==true) fail(400,'consent_required');
  if(!validToken(attemptId)||typeof moves!=='string'||moves.length<1||moves.length>MAX_MOVES||!/^[UDLR]+$/.test(moves)) fail(400,'invalid_attempt');
  await ratePair(env,'submit',String(user.github_id),30,1500);
  const attemptHash=await hash(attemptId), sequenceHash=await hash(moves);
  const attempt=()=>first(env,`SELECT * FROM attempts WHERE attempt_hash=? AND github_id=? AND level_id=? AND revision=?`,
    attemptHash,user.github_id,scope.key,revision);
  let row=await attempt();
  if(!row||row.expires_at<=Date.now()||(dailyDate!==undefined&&utcDate(row.started_at)!==dailyDate)) fail(404,'attempt_unknown_or_expired');
  if(row.completed_at!=null) {
    if(row.sequence_hash!==sequenceHash) fail(409,'attempt_already_completed');
    return json(resultFor(row),200,ctx.origin);
  }
  const daily=dailyDate!==undefined;
  if(daily&&utcDate()!==dailyDate) fail(409,'daily_closed');
  const verified=replay(level,moves);
  // Compare-and-set, server SQL time; trigger atomically updates all boards.
  await stmt(env,`UPDATE attempts SET completed_at=${NOW},elapsed_ms=${NOW}-started_at,expires_at=${NOW}+?,
      sequence_hash=?,login=(SELECT login FROM sessions WHERE token_hash=?),moves=?,pushes=?
    WHERE attempt_hash=? AND github_id=? AND level_id=? AND revision=? AND completed_at IS NULL
      AND expires_at>${NOW} AND started_at<=${NOW}${daily?` AND ${NOW}<?`:''}
      AND EXISTS(SELECT 1 FROM sessions WHERE token_hash=? AND github_id=? AND expires_at>${NOW})`,
    RETRY_MS,sequenceHash,user.tokenHash,verified.moves,verified.pushes,attemptHash,user.github_id,scope.key,revision,...(daily?[scope.endsAt]:[]),user.tokenHash,user.github_id).run();
  row=await attempt();
  if(!row||row.completed_at==null||row.expires_at<=Date.now()) fail(409,'attempt_not_accepted');
  if(row.sequence_hash!==sequenceHash) fail(409,'attempt_already_completed');
  return json(resultFor(row),200,ctx.origin);
}
async function leaderboard(request,url,ctx,env) {
  const params=query(url,['levelId','revision'],['category','dailyDate']);
  const levelId=params.get('levelId'), revision=params.get('revision'), category=params.get('category')??'moves';
  getLevel(levelId,revision);
  const dailyDate=params.get('dailyDate')??undefined,scope=rankingScope(levelId,dailyDate);
  if(!Object.hasOwn(ORDERINGS,category)) fail(400,'invalid_category');
  await publicRate(request,env);
  let user=null;
  if(request.headers.has('Authorization')) {
    if(!ctx.origin) fail(403,'origin_required');
    user=await session(request,env);
  }
  const key=[scope.key,revision,category];
  const ordering=ORDERINGS[category];
  const cols='p.login,s.moves,s.pushes,s.elapsed_ms,s.completed_at';
  const from='FROM best_scores s JOIN players p ON p.github_id=s.github_id WHERE s.level_id=? AND s.revision=? AND s.category=?';
  // A single read transaction prevents top entries, count, personal position
  // and first submission disagreeing while an attempt commits or is erased.
  const statements=[
    stmt(env,`SELECT ${cols} ${from} ORDER BY ${ordering} LIMIT 50`,...key),
    stmt(env,`SELECT ${cols} FROM first_scores s JOIN players p ON p.github_id=s.github_id
      WHERE s.level_id=? AND s.revision=? ORDER BY s.seq LIMIT 1`,scope.key,revision),
    stmt(env,'SELECT COUNT(*) AS n FROM best_scores WHERE level_id=? AND revision=? AND category=?',...key),
  ];
  if(user) {
    // Count the indexed prefix ahead of this specific player's best, using
    // exactly the same deterministic tuple as the top-50 query.
    const ahead=ordering.replaceAll('s.','other.');
    statements.push(stmt(env,`SELECT ${cols},1+(SELECT COUNT(*) FROM best_scores other WHERE
      other.level_id=s.level_id AND other.revision=s.revision AND other.category=s.category
      AND (${ahead}) < (${ordering})) AS rank ${from} AND s.github_id=?
      AND EXISTS(SELECT 1 FROM sessions WHERE token_hash=? AND github_id=s.github_id AND expires_at>${NOW})`,
      ...key,user.github_id,user.tokenHash));
  }
  const [top,firstRow,total,personal]=await env.DB.batch(statements);
  const firstSolver=firstRow.results[0],mine=personal?.results[0];
  return json({levelId,revision,category,...(dailyDate!==undefined?{dailyDate}:{}),entries:top.results.map((row,index)=>({rank:index+1,...publicScore(row)})),
    firstSolver:firstSolver?publicScore(firstSolver):null,totalPlayers:total.results[0].n,myEntry:mine?{rank:mine.rank,...publicScore(mine)}:null},200,ctx.origin);
}
async function deleteScores(request,ctx,env) {
  const user=await session(request,env);
  if((await requestJson(request,['confirm'],128)).confirm!==true) fail(400,'confirmation_required');
  const cutoff=Date.now();
  const admission='SELECT 1 AS admitted FROM sessions WHERE token_hash=? AND github_id=? AND expires_at>?';
  const guard=[user.tokenHash,user.github_id,cutoff];
  const active=`EXISTS(${admission})`;
  // D1 batch is one transaction: use one server cutoff and check the same
  // admission in that transaction. No false success or partial deletion
  // when a concurrent logout wins before the batch.
  const results=await env.DB.batch([stmt(env,admission,...guard),
    ...['best_scores','first_scores','attempts','players'].map(table=>
      stmt(env,`DELETE FROM ${table} WHERE github_id=? AND ${active}`,user.github_id,...guard))]);
  if(results[0]?.results?.[0]?.admitted!==1) fail(401,'sign_in_required');
  return json({removed:true},200,ctx.origin);
}
const routes = Object.freeze({
  '/api/guest':['POST',createGuest], '/api/guest/name':['POST',renameGuest],
  '/api/guest/recovery':['POST',issueRecovery], '/api/guest/restore':['POST',restoreGuest],
  '/api/session/exchange':['POST',exchange], '/api/session':['GET',async(request,ctx,env)=>{
    const user=await session(request,env);return json({user:user.public_id?guestUser(user):{login:user.login},expiresAt:user.expires_at},200,ctx.origin);
  }],
  '/api/logout':['POST',async(request,ctx,env)=>{
    const user=await session(request,env);
    await stmt(env,'DELETE FROM sessions WHERE token_hash=?',user.tokenHash).run();
    return json({signedOut:true},200,ctx.origin);
  }],
  '/api/attempts/start':['POST',startAttempt], '/api/scores':['POST',submit],
  '/api/scores/delete':['POST',deleteScores],
});
export default {
  async fetch(request,env) {
    let origin;
    try {
      const ctx=config(env), url=new URL(request.url);
      if(url.origin!==ctx.api.origin) fail(421,'wrong_host');
      const suppliedOrigin=request.headers.get('Origin');
      if(suppliedOrigin!==null&&suppliedOrigin!==ctx.origin) fail(403,'origin_denied');
      if(suppliedOrigin===ctx.origin) origin=ctx.origin;
      if(['/auth/github','/auth/callback','/api/session/exchange'].includes(url.pathname)) requireOAuth(env);
      if(url.pathname==='/auth/github'&&request.method==='GET') return await authStart(request,url,ctx,env);
      if(url.pathname==='/auth/callback'&&request.method==='GET') return await authCallback(request,url,ctx,env);
      if(url.pathname==='/api/daily'&&request.method==='GET') {
        query(url,[]);return json(dailyInfo(),200,origin);
      }
      if(url.pathname==='/api/leaderboard'&&request.method==='GET') {
        // A public read may be made without an Origin (e.g. direct link).
        return await leaderboard(request,url,{...ctx,origin},env);
      }
      const route=['/api/daily','/api/leaderboard'].includes(url.pathname)?['GET']:Object.hasOwn(routes,url.pathname)?routes[url.pathname]:null;
      if(!route) fail(404,'not_found');
      if(!origin) fail(403,'origin_required');
      if(request.method==='OPTIONS') {
        if(request.headers.get('Access-Control-Request-Method')!==route[0]) fail(403,'preflight_denied');
        const requested=(request.headers.get('Access-Control-Request-Headers')||'').toLowerCase().split(',').map(s=>s.trim()).filter(Boolean);
        if(requested.some(x=>!['authorization','content-type'].includes(x))) fail(403,'preflight_denied');
        const h=headers(origin);
        h.set('Access-Control-Allow-Methods',route[0]);
        h.set('Access-Control-Allow-Headers','authorization, content-type');
        h.set('Access-Control-Max-Age','600');
        return new Response(null,{status:204,headers:h});
      }
      if(request.method!==route[0]) fail(405,'method_not_allowed');
      if(url.search) fail(400,'invalid_query');
      return await route[1](request,ctx,env);
    } catch(e) {
      if(e instanceof HttpError) return json({error:e.code},e.status,origin,e.status===429?{'Retry-After':'60'}:{});
      return json({error:'service_unavailable'},503,origin);
    }
  },
  async scheduled(_event,env,ctx) {
    ctx.waitUntil((async()=>{
      const now=Date.now();
      // Index-backed bounded cleanup, not a scan or a bulk purge of scores.
      for(const [table,key] of [['oauth_states','state_hash'],['signin_tickets','ticket_hash'],['sessions','token_hash'],['attempts','attempt_hash']]) {
        await stmt(env,`DELETE FROM ${table} WHERE ${key} IN
          (SELECT ${key} FROM ${table} WHERE expires_at<=? ORDER BY expires_at LIMIT 1000)`,now).run();
      }
      await stmt(env,`UPDATE guest_profiles SET recovery_used_hash=NULL,recovery_retry_until=NULL WHERE id IN
        (SELECT id FROM guest_profiles WHERE recovery_retry_until<=? ORDER BY recovery_retry_until LIMIT 1000)`,now).run();
      await stmt(env,`DELETE FROM guest_profiles WHERE id IN
        (SELECT g.id FROM guest_profiles g WHERE g.recovery_hash IS NULL AND g.expires_at<=?
        AND NOT EXISTS(SELECT 1 FROM players p WHERE p.github_id=-g.id) ORDER BY g.expires_at LIMIT 1000)`,now).run();
      await stmt(env,`DELETE FROM rate_limits WHERE (bucket,subject,window_at) IN
        (SELECT bucket,subject,window_at FROM rate_limits WHERE expires_at<=? ORDER BY expires_at LIMIT 1000)`,now).run();
    })());
  }
};
