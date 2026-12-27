// Original deterministic CrateTrail board generator, independent of any
// existing Sokoban collection. Reverse pull makes each puzzle solvable by
// construction; the shipping engine replays every published solution.
import { writeFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { parseLevel, move, isSolved } from '../engine.js';

const CATALOG_VERSION='cratetrail-v1';
const RULES_VERSION='sokoban-v1';
const GENERATOR_VERSION='reverse-pull-a-star-v1';
const hash=value=>createHash('sha256').update(value,'utf8').digest('hex');
const SEED=0x43524154;  // "CRAT"
let randomState=SEED;
function rand() {
  let t=randomState=(randomState+0x6D2B79F5)>>>0;
  t=Math.imul(t^(t>>>15),t|1); t^=t+Math.imul(t^(t>>>7),t|61);
  return ((t^(t>>>14))>>>0)/4294967296;
}
const int=n=>Math.floor(rand()*n);
const pick=a=>a[int(a.length)];
const shuffle=a=>{
  const b=[...a]; for(let i=b.length-1;i>0;i--){const j=int(i+1); [b[i],b[j]]=[b[j],b[i]];} return b;
};
const dirs=['U','R','D','L'];
const opposite=[2,3,0,1];
const delta=[[0,-1],[1,0],[0,1],[-1,0]];
const oppositeChar={U:'D',D:'U',L:'R',R:'L'};
const inverse=walk=>[...walk].reverse().map(c=>oppositeChar[c]).join('');

const specs=[
  {id:'trail',name:'Trailhead',description:'One crate and a few friendly turns. Learn the rules at your pace.',n:1,w:7,h:7,variation:2,min:3,max:7,pulls:14,holes:0.10,search:500},
  {id:'fork',name:'Crossroads',description:'Two crates, shared routes and careful positioning.',n:2,w:8,h:8,variation:2,min:7,max:13,pulls:28,holes:0.12,search:2500},
  {id:'woods',name:'Timberland',description:'Three crates and more interior obstacles.',n:3,w:9,h:9,variation:2,min:12,max:20,pulls:38,holes:0.14,search:3500},
  {id:'ridge',name:'Stone Ridge',description:'Four crates, narrow passages and deliberate planning.',n:4,w:10,h:9,variation:3,min:18,max:28,pulls:50,holes:0.15,search:5500},
  {id:'summit',name:'Summit',description:'Five crates across larger, more intricate warehouses.',n:5,w:11,h:10,variation:3,min:25,max:36,pulls:66,holes:0.17,search:6500},
  {id:'master',name:'Expedition',description:'Six crates and long solutions for patient puzzle solvers.',n:6,w:12,h:11,variation:3,min:32,max:47,pulls:82,holes:0.18,search:7000},
];
const counts=[167,167,167,167,166,166];
const packs=specs.map(({id,name,description},i)=>({id,name,description,count:counts[i]}));

function makeBoard(w,h,floor,goals=[]) {
  const p=w*h, adj=Array.from({length:p},()=>[-1,-1,-1,-1]);
  for(let i=0;i<p;i++) if(floor[i]){
    const x=i%w,y=Math.floor(i/w);
    for(let d=0;d<4;d++){
      const nx=x+delta[d][0],ny=y+delta[d][1], j=ny*w+nx;
      if(nx>=0&&nx<w&&ny>=0&&ny<h&&floor[j])adj[i][d]=j;
    }
  }
  return {w,h,floor,adj,goals:[...goals],goalSet:new Set(goals),cells:Array.from({length:p},(_,i)=>i).filter(i=>floor[i])};
}
function reach(board,boxes,player,withPaths=true) {
  const occupied=boxes instanceof Set?boxes:new Set(boxes);
  const seen=new Uint8Array(board.w*board.h), paths=withPaths?Array(seen.length):null;
  const q=[player]; seen[player]=1; if(paths)paths[player]='';
  let minimum=player;
  for(let k=0;k<q.length;k++){
    const i=q[k];
    minimum=Math.min(minimum,i);
    for(let d=0;d<4;d++){
      const n=board.adj[i][d];
      if(n<0||seen[n]||occupied.has(n))continue;
      seen[n]=1;q.push(n);
      if(paths)paths[n]=paths[i]+dirs[d];
    }
  }
  return {seen,paths,minimum,count:q.length};
}
function render(board,boxes,player) {
  const occupied=new Set(boxes), out=[];
  for(let y=0;y<board.h;y++){
    let row='';
    for(let x=0;x<board.w;x++){
      const i=y*board.w+x;
      if(!board.floor[i])row+='#';
      else if(i===player)row+=board.goalSet.has(i)?'+':'@';
      else if(occupied.has(i))row+=board.goalSet.has(i)?'*':'$';
      else row+=board.goalSet.has(i)?'.':' ';
    }
    out.push(row);
  }
  return out;
}
function fromRows(rows) {
  const state=parseLevel(rows), {width:w,height:h}=state;
  const toIndex=k=>{const [x,y]=k.split(',').map(Number);return y*w+x;};
  const floor=new Uint8Array(w*h); for(const k of state.floor)floor[toIndex(k)]=1;
  return {board:makeBoard(w,h,floor,[...state.targets].map(toIndex)),boxes:[...state.crates].map(toIndex).sort((a,b)=>a-b),player:state.player.y*w+state.player.x};
}

// Static distances to goals are optimistic lower bounds: a reverse push
// treats other crates and player reachability as absent. Best assignment
// avoids counting the same target twice for different crates.
function makeHeuristic(board) {
  const dist=board.goals.map(g=>{
    const result=new Int16Array(board.floor.length);result.fill(30000);result[g]=0;
    const q=[g];
    for(let i=0;i<q.length;i++){
      const p=q[i];
      for(let d=0;d<4;d++){
        const prev=board.adj[p][d], support=prev<0?-1:board.adj[prev][d];
        if(support<0||result[prev]!==30000)continue;
        result[prev]=result[p]+1;q.push(prev);
      }
    }
    return result;
  });
  const cache=new Map();
  return boxes=>{
    const key=boxes.join(','); if(cache.has(key))return cache.get(key);
    const n=boxes.length,m=1<<n,dp=new Int32Array(m);dp.fill(300000);dp[0]=0;
    for(let mask=0;mask<m;mask++){
      if(dp[mask]===300000)continue;
      let i=0;for(let v=mask;v;v&=v-1)i++;
      if(i===n)continue;
      for(let g=0;g<n;g++)if(!(mask&(1<<g))){
        const d=dist[g][boxes[i]];
        if(d!==30000){const next=mask|(1<<g);dp[next]=Math.min(dp[next],dp[mask]+d);}
      }
    }
    const answer=dp[m-1]; cache.set(key,answer);return answer;
  };
}
class Heap {
  constructor(){this.a=[];}
  less(a,b){return a.f!==b.f?a.f<b.f:a.h!==b.h?a.h<b.h:a.serial<b.serial;}
  add(x){const a=this.a;let i=a.length;a.push(x);while(i){const p=(i-1)>>1;if(!this.less(x,a[p]))break;a[i]=a[p];i=p;}a[i]=x;}
  pop(){
    const a=this.a,top=a[0],last=a.pop();if(a.length){
      let i=0;
      while(true){let c=i*2+1;if(c>=a.length)break;if(c+1<a.length&&this.less(a[c+1],a[c]))c++;if(!this.less(a[c],last))break;a[i]=a[c];i=c;}a[i]=last;
    }
    return top;
  }
  get length(){return this.a.length;}
}
// A* by push count; key includes reachable player component, not one exact
// square. A goal popped from the heap proves a minimum PUSH count, not
// necessarily a minimum number of walking steps. Budget expiry proves nothing.
function optimal(board,boxes,player,heur,budget) {
  const rootH=heur(boxes);
  if(rootH>=300000)return null;
  let serial=0, expanded=0;
  const heap=new Heap(),best=new Map();
  const rootReach=reach(board,boxes,player,false), rootKey=boxes.join(',')+'|'+rootReach.minimum;
  heap.add({boxes, player, g:0,h:rootH,f:rootH,key:rootKey,serial:serial++,route:''});
  best.set(rootKey,0);
  while(heap.length && expanded<budget){
    const node=heap.pop(); if(best.get(node.key)!==node.g)continue;
    if(node.h===0&&node.boxes.every(x=>board.goalSet.has(x)))return {solution:node.route,pushes:node.g,expanded};
    expanded++;const occupied=new Set(node.boxes),r=reach(board,occupied,node.player);
    for(let k=0;k<node.boxes.length;k++){
      const b=node.boxes[k];
      for(let d=0;d<4;d++){
        const dest=board.adj[b][d],support=board.adj[b][opposite[d]];
        if(dest<0||support<0||occupied.has(dest)||!r.seen[support])continue;
        const next=[...node.boxes];next[k]=dest;next.sort((a,b)=>a-b);
        const h=heur(next);if(h>=300000)continue;
        const nr=reach(board,next,b,false),key=next.join(',')+'|'+nr.minimum,g=node.g+1;
        if(best.has(key)&&best.get(key)<=g)continue;
        best.set(key,g);
        heap.add({boxes:next,player:b,g,h,f:g+h,key,serial:serial++,route:node.route+r.paths[support]+dirs[d]});
      }
    }
  }
  return null;
}

function terrain(spec){
  const w=spec.w+int(spec.variation),h=spec.h+int(spec.variation);
  const floor=new Uint8Array(w*h);
  for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++)floor[y*w+x]=1;
  const amount=Math.floor((w-2)*(h-2)*(spec.holes+rand()*.065));
  for(let i=0;i<amount;i++){
    const x=1+int(w-2),y=1+int(h-2),p=y*w+x;
    floor[p]=0;
    // A few two-cell barriers give meaningful corners and passages,
    // while keeping interior walls connected to existing terrain.
    if(i%5===0&&rand()<.6){
      const d=pick(delta); const nx=x+d[0],ny=y+d[1];
      if(nx>0&&nx<w-1&&ny>0&&ny<h-1)floor[ny*w+nx]=0;
    }
  }
  let b=makeBoard(w,h,floor);
  if(b.cells.length<spec.n*4+8||reach(b,[],b.cells[0],false).count!==b.cells.length)return null;
  const eligible=b.cells.filter(p=>b.adj[p].some((stand,d)=>stand>=0&&b.adj[stand][d]>=0));
  if(eligible.length<spec.n*2)return null;
  // Vary target distribution between grouped warehouses and scattered goals.
  const anchor=pick(eligible),ax=anchor%w,ay=Math.floor(anchor/w),cluster=rand()<.6;
  const ordered=shuffle(eligible);
  if(cluster){
    const noisy=new Map(ordered.map(i=>[i,Math.abs(i%w-ax)+Math.abs(Math.floor(i/w)-ay)+rand()*5]));
    ordered.sort((a,c)=>noisy.get(a)-noisy.get(c));
  }
  const goals=ordered.slice(0,spec.n);
  b=makeBoard(w,h,floor,goals);
  return b;
}

function reversePuzzle(spec,desired) {
  const board=terrain(spec);if(!board)return null;
  const heur=makeHeuristic(board);
  let boxes=[...board.goals].sort((a,b)=>a-b), player=pick(board.cells.filter(i=>!board.goalSet.has(i)));
  let route='',pushes=0,best=null;
  const seen=new Set([boxes.join(',')]);
  for(let step=0;step<spec.pulls;step++){
    const occupied=new Set(boxes),r=reach(board,occupied,player),options=[];
    for(let k=0;k<boxes.length;k++)for(let d=0;d<4;d++){
      const b=boxes[k],stand=board.adj[b][d],retreat=stand<0?-1:board.adj[stand][d];
      if(stand<0||retreat<0||occupied.has(stand)||occupied.has(retreat)||!r.seen[stand])continue;
      const next=[...boxes];next[k]=stand;next.sort((a,b)=>a-b);
      const signature=next.join(',');
      if(seen.has(signature))continue;
      const h=heur(next);
      if(h>=300000)continue;
      const off=next.filter(x=>!board.goalSet.has(x)).length;
      // Prefer increasingly displaced boxes, but allow sideways moves/turns
      // instead of selecting only greedy reversible corridors.
      options.push({next,player:retreat,trail:r.paths[stand]+dirs[d],signature,h,off,score:h*1.45+off*.85+rand()*7});
    }
    if(!options.length)break;
    options.sort((a,b)=>b.score-a.score);
    const top=Math.min(options.length,rand()<.75?3:6);
    const c=options[Math.min(top-1,int(top))];
    boxes=c.next; player=c.player; route+=c.trail; pushes++; seen.add(c.signature);
    if(c.h>=spec.min && c.off>=Math.ceil(spec.n*.7) && c.h>=(best?.h??0)){
      best={h:c.h,off:c.off,boxes:[...boxes],player,route,pushes};
    }
    if(c.h>=desired && c.off>=Math.ceil(spec.n*.7)&&pushes>=desired)break;
  }
  if(!best||best.h<desired||best.pushes>best.h*2.3)return null;
  const proved=optimal(board,best.boxes,best.player,heur,spec.search);
  const solution=proved?.solution??inverse(best.route);
  return {rows:render(board,best.boxes,best.player),solution,bound:best.h,optimal:proved?.pushes};
}
function signature(rows){
  let a=rows.map(row=>row.replace(/@/g,' ').replace(/\+/g,'.').padEnd(Math.max(...rows.map(r=>r.length)),' ').split(''));
  const sigs=[];
  for(let i=0;i<4;i++){
    sigs.push(a.map(row=>row.join('')).join('\n'));
    sigs.push(a.map(row=>[...row].reverse().join('')).join('\n'));
    a=Array.from({length:a[0].length},(_,x)=>a.map(row=>row[x]).reverse());
  }
  return sigs.sort()[0];
}

const tutorials=[
  {title:'First Push', rows:['#####','#@$.#','#####']},
  {title:'A Little Further', rows:['#######','#@ $ .#','#     #','#######']},
  {title:'Turn the Corner',rows:['#######','#     #','# @$  #','#   . #','#     #','#######']},
  {title:'Walk Around',rows:['#######','#  .  #','#  $@ #','#  #  #','#     #','#######']},
  {title:'Keep a Lane Open',rows:['########','#   #  #','#   $  #','# @ #. #','#      #','########']},
  {title:'Two Arrivals',rows:['########','#@ $ . #','#  $ . #','#      #','########']},
  {title:'Switchback',rows:['########','# .    #','# #    #','#   $  #','#    @ #','########']},
  {title:'A Shared Passage',rows:['########','# .  . #','# $$   #','#  #   #','#   @  #','########']},
];
const names=['Lantern','Waystone','Driftwood','Copper','Pine','Moss','Echo','Pebble','Brook','Ember','Maple','Fern','Canyon','Cairn','Harbor','Sage','Quartz','Juniper','Birch','Willow'];
function record(spec,index,title,result){
  let s=parseLevel(result.rows);
  if(isSolved(s))throw Error('generated level already solved');
  let solution='';
  for(const dir of result.solution){
    const next=move(s,dir);if(next===s)throw Error('illegal generated solution');
    s=next;solution+=dir;
    // A player wins at the first solved frame; walking afterwards must not
    // inflate a reference move count or yield an invalid leaderboard trace.
    if(isSolved(s))break;
  }
  if(!isSolved(s))throw Error('reverse route did not solve');
  if(result.optimal!=null&&result.optimal!==s.pushes)throw Error('wrong optimum count');
  const id=spec.id+'-'+String(index+1).padStart(3,'0');
  return {id,pack:spec.id,title,revision:hash(RULES_VERSION+'\n'+JSON.stringify(result.rows)),rows:result.rows,solution,referencePushes:s.pushes,minimumPushBound:result.bound,...(result.optimal==null?{}:{optimalPushes:result.optimal})};
}
const all=[],used=new Set();
for(let pi=0;pi<specs.length;pi++){
  const spec=specs[pi],list=[],generated=[];let attempts=0;
  // Give every pack its own deterministic random stream.
  randomState=(SEED^Math.imul(pi+1,0x9E3779B9))>>>0;
  if(pi===0)for(const t of tutorials){
    const p=fromRows(t.rows),heur=makeHeuristic(p.board),solved=optimal(p.board,p.boxes,p.player,heur,20000);
    if(!solved)throw Error('unsolved original tutorial '+t.title);
    const result={rows:t.rows,solution:solved.solution,bound:heur(p.boxes),optimal:solved.pushes};
    const key=signature(result.rows);if(used.has(key))throw Error('duplicate tutorial');
    used.add(key);list.push(record(spec,list.length,t.title,result));
  }
  const count=counts[pi]-list.length;
  while(generated.length<count && attempts<50000){
    const desired=spec.min+int(spec.max-spec.min+1);
    attempts++;
    const p=reversePuzzle(spec,desired);
    if(!p)continue;
    const key=signature(p.rows);if(used.has(key))continue;
    used.add(key);
    generated.push(p);
  }
  if(generated.length!==count)throw Error('unable to fill '+spec.id+' after '+attempts+' attempts: '+generated.length);
  // Within each pack, increasingly displaced crates provide a sensible
  // progression. Optimal count is shown only when the solver proves it.
  generated.sort((a,b)=>(a.optimal??a.bound)-(b.optimal??b.bound)||a.bound-b.bound);
  for(const p of generated){
    const n=list.length;
    const kind=['Path','Pass','Crossing','Mill','Way','Bend','Storehouse','Landing','Basin'][Math.floor(n/names.length)];
    list.push(record(spec,n,names[n%names.length]+' '+kind,p));
  }
  all.push(...list);
  const vals=list.map(l=>l.referencePushes).sort((a,b)=>a-b);
  console.error(spec.name, list.length,'levels;',attempts,'attempts;', 'pushes min/median/max', vals[0],vals[Math.floor(vals.length/2)],vals.at(-1), 'proved optimal',list.filter(l=>l.optimalPushes!=null).length);
}
const catalogRevision=hash(CATALOG_VERSION+'\n'+RULES_VERSION+'\n'+JSON.stringify(all.map(l=>[l.id,l.revision])));
const output='// Generated by tools/generate-levels.mjs from original seeded boards.\n// Each solution was replayed through engine.js; optimum means pushes only.\n// Preserve released ids/board revisions on future updates; append new records.\n'+
 'export const catalogVersion = '+JSON.stringify(CATALOG_VERSION)+';\n'+
 'export const rulesVersion = '+JSON.stringify(RULES_VERSION)+';\n'+
 'export const generatorVersion = '+JSON.stringify(GENERATOR_VERSION)+';\n'+
 'export const catalogRevision = '+JSON.stringify(catalogRevision)+';\n'+
 'export const packs = '+JSON.stringify(packs,null,2)+';\n'+
 'export const levels = [\n'+all.map(l=>'  '+JSON.stringify(l)).join(',\n')+'\n];\nexport default levels;\n';
const destination=fileURLToPath(new URL('../levels.js',import.meta.url));
if(process.argv.includes('--check')){
  if(readFileSync(destination,'utf8')!==output)throw Error('Generated levels differ from checked-in data');
  console.log('Verified deterministic generation:',all.length);
}else{writeFileSync(destination,output);console.log('Generated',all.length,'unique verified levels.');}
