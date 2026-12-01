// Derived from make.fun's two-phase 1.0.0 (MIT), itself derived from cubejs 1.3.2 (MIT).
// New work Copyright (c) 2026. Licensed under the MIT License; see LICENSE and NOTICE.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Cube, moveName, parseMoves } from './cube.mjs';
import { initTables, solve } from './twophase.mjs';

const input = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const output = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const A = [1, 2, 0, 4, 5, 3];
const B = [0, 2, 4, 3, 5, 1];
const BASE_NODES = 5_000_000;
const SWEEP_NODES = 250_000;
const DEEP_NODES = 10_000_000;
const IMPROVEMENT_CAP = 900_000_000;
const BASE_VIEWS = [0, 1, 2, 3, 6, 7];
const DEEP_FIRST = [5, 28];
const TARGET = 17;
const DEEP_OPEN_NODES = 30_000_000;
const FORCED_FACES = [1, 2, 4, 5];
const FORCED_ORIENTATIONS = [0, 1, 3];
const FORCED_POWERS = [0, 2];
const invert = moves => moves.slice().reverse().map(m => Math.floor(m / 3) * 3 + 2 - m % 3);
function enumerateOrientations() {
  const orientations = [[0, 1, 2, 3, 4, 5]];
  const seen = new Set([orientations[0].join('')]);
  for (const p of orientations) {
    for (const g of [A, B]) {
      const q = p.map(f => g[f]);
      const key = q.join('');
      if (!seen.has(key)) {
        seen.add(key);
        orientations.push(q);
      }
    }
  }
  return orientations;
}
const rotateMoves = (moves, perm) => moves.map(m => 3 * perm[Math.floor(m / 3)] + m % 3);
function verified(cube, moves) {
  if (moves === null) return null;
  const text = moves.map(moveName).join(' ') + '\n';
  if (Buffer.byteLength(text, 'utf8') > 1024) return null;
  const parsed = parseMoves(text);
  return parsed !== null && cube.clone().apply(parsed).isSolved() ? { moves: parsed, text } : null;
}
function write(id, text) {
  const dir = join(output, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'solution.txt'), text);
}

initTables();
const cases = [];
for (let i = 1; i <= 10; i++) {
  const id = `i${String(i).padStart(3, '0')}`;
  const cube = Cube.fromFacelets(readFileSync(join(input, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}: invalid cube`);
  const answer = verified(cube, solve(cube, { maxLength: 22, first: true }).moves);
  if (answer === null) throw new Error(`${id}: no verified safety solution`);
  write(id, answer.text);
  cases.push({ id, cube, safety: answer.moves, best: answer.moves });
}
try {
const orientations = enumerateOrientations();
const undo = orientations.map(p => {
  const inverse = [];
  p.forEach((face, old) => { inverse[face] = old; });
  return inverse;
});
const sweepViews = Array.from({ length: 48 }, (_, v) => v).filter(v => v%2 && !BASE_VIEWS.includes(v));
let remaining = IMPROVEMENT_CAP;
// Keep reclaimed work outside the intervening windows until the protected
// passes have run. Returning it restores the balance to actual visits spent.
let reserved = 0;
function reserve(visits) {
  remaining -= visits;
  reserved += visits;
}
for (const item of cases) {
  item.numericId = Number(item.id.slice(1));
  item.forward = invert(item.safety);
  item.d = 0;
  item.s = 0;
  item.p = 0;
  item.t = 0;
  item.r = 0;
  item.g = 0;
  item.h = 0;
}
function searchView(T, Q, v, ceiling, allowance, floor, cachedForward) {
  if (remaining - floor < allowance) return null;
  const k = Math.floor(v / 2);
  const odd = v % 2;
  const reconstruction = odd ? Q : (cachedForward ?? invert(Q));
  const view = v === 0 ? T : new Cube().apply(rotateMoves(reconstruction, orientations[k]));
  return searchOriented(view, k, odd, ceiling, allowance);
}
function searchOriented(view, k, odd, ceiling, allowance, checkpoint) {
  const result = solve(view, { maxLength: ceiling, nodes: allowance, first: false, checkpoint });
  remaining -= result.nodes;
  if (checkpoint) reserved += result.reused;
  if (result.moves === null) return null;
  const mapped = rotateMoves(result.moves, undo[k]);
  return odd ? invert(mapped) : mapped;
}
function accept(item, candidate) {
  const answer = verified(item.cube, candidate);
  if (answer === null || answer.moves.length >= item.best.length) return 0;
  const saved = item.best.length - answer.moves.length;
  item.best = answer.moves;
  write(item.id, answer.text);
  return saved;
}
function tryView(item, v, allowance, floor = 0) {
  return accept(item, searchView(item.cube, item.safety, v, item.best.length - 1,
    allowance, floor, item.forward));
}
function reduceMoves(moves) {
  const stack = [];
  for (const m of moves) {
    const face = Math.floor(m / 3);
    if (stack.length === 0 || Math.floor(stack[stack.length - 1] / 3) !== face) {
      stack.push(m);
    } else {
      const sum = (stack.pop() % 3 + 1 + m % 3 + 1) % 4;
      if (sum !== 0) stack.push(3 * face + sum - 1);
    }
  }
  return stack;
}
function tryForced(item, job, allowance, floor) {
  if (remaining - floor < allowance) return;
  // Rotated inverse(prefix) multiplied by the fixed oriented cube is the
  // same residual as reconstructing the entire current solution each time.
  const index = 2 * job.k + Number(job.inverse);
  item.forcedRoots ??= [];
  if (!item.forcedRoots[index]) {
    const word = job.inverse ? item.forward : item.safety;
    item.forcedRoots[index] = new Cube().apply(rotateMoves(word, orientations[job.k]));
  }
  const root = item.forcedRoots[index];
  const view = new Cube().apply(invert(job.moves)).cornerMultiply(root).edgeMultiply(root);
  // A fixed turn in the same frame defines the same residual even when its
  // reconstruction word changes. Retain completed depth layers for the retry.
  let checkpoint;
  if (retryJobs.has(job)) {
    item.prefixHistory ??= new Map();
    if (!item.prefixHistory.has(job)) item.prefixHistory.set(job, {});
    checkpoint = item.prefixHistory.get(job);
  }
  const ceiling = item.best.length - job.moves.length - 1;
  const Y = searchOriented(view, job.k, true, ceiling, allowance, checkpoint);
  if (Y === null) return;
  const X = rotateMoves(job.moves, undo[job.k]).concat(Y);
  accept(item, reduceMoves(job.inverse ? invert(X) : X));
}
const singles = [];
for (const power of FORCED_POWERS) {
  for (const face of FORCED_FACES) {
    for (const k of FORCED_ORIENTATIONS) {
      for (const inverse of [false, true]) singles.push({ moves: [3 * face + power], k, inverse });
    }
  }
}
function extend(jobs) {
  const result = [];
  for (const [offset, flip] of [[1, false], [1, true], [-1, false], [-1, true]]) {
    for (const job of jobs) {
      const last = job.moves[job.moves.length - 1];
      const index = FORCED_FACES.indexOf(Math.floor(last / 3));
      const face = FORCED_FACES[(index + offset + 4) % 4];
      const power = flip ? 2 - last % 3 : last % 3;
      result.push({ moves: job.moves.concat(3 * face + power), k: job.k, inverse: job.inverse });
    }
  }
  return result;
}
const retryJobs = new Set(singles.slice(0, 16));
const pairs = extend(singles);
const triples = extend(pairs);
function prependPhaseTwo(jobs) {
  const result = [];
  for (const m of [0, 2, 9, 11, 1, 4, 7, 10, 13, 16]) {
    const face = Math.floor(m / 3);
    for (const job of jobs) {
      const next = Math.floor(job.moves[0] / 3);
      if (face === next || (face === (next + 3) % 6 && face > next)) continue;
      result.push({ moves: [m, ...job.moves], k: job.k, inverse: job.inverse });
    }
  }
  return result;
}
const mixedPairs = prependPhaseTwo(singles);
const mixedTriples = prependPhaseTwo(mixedPairs);
let floor = Math.max(0, remaining - 300_000_000);
for (const item of cases) {
  for (const v of BASE_VIEWS) {
    if (item.best.length > 14 && remaining - floor >= BASE_NODES)
      tryView(item, v, BASE_NODES, floor);
  }
}
floor = Math.max(0, remaining - 52_500_000);
for (const item of cases) {
  for (const v of sweepViews) {
    if (item.best.length <= 16 || remaining - floor < SWEEP_NODES) break;
    if (item.best.length >= 19) tryView(item, v, SWEEP_NODES, floor);
    else reserve(SWEEP_NODES);
  }
}
floor = Math.max(0, remaining - DEEP_OPEN_NODES);
while (remaining - floor >= DEEP_NODES) {
  let selected = null;
  for (const item of cases) {
    const m = item.best.length;
    const limit = m <= TARGET ? 0 : m <= 19 ? 2 : 1;
    if (item.d >= limit) continue;
    if (selected === null || m < selected.best.length ||
        (m === selected.best.length && item.numericId < selected.numericId)) selected = item;
  }
  if (selected === null) break;
  tryView(selected, DEEP_FIRST[selected.d], DEEP_NODES, floor);
  selected.d++;
}
function runPrefixes(counter, jobs, minLength, allowance, phaseFloor, priceAt18 = allowance) {
  while (remaining - phaseFloor >= Math.min(allowance, priceAt18)) {
    let selected = null;
    for (const item of cases) {
      if (item.best.length < minLength || item[counter] >= jobs.length) continue;
      if (selected === null || item[counter] < selected[counter] ||
          (item[counter] === selected[counter] && (item.best.length > selected.best.length ||
            (item.best.length === selected.best.length && item.numericId < selected.numericId)))) {
        selected = item;
      }
    }
    if (selected === null) break;
    const price = selected.best.length === 18 ? priceAt18 : allowance;
    if (remaining - phaseFloor < price) break;
    tryForced(selected, jobs[selected[counter]], price, phaseFloor);
    selected[counter]++;
  }
}
runPrefixes('s', singles, 18, 250_000, Math.max(0, remaining - 100_000_000));
runPrefixes('p', pairs, 19, 25_000, Math.max(0, remaining - 30_000_000));
runPrefixes('t', triples, 19, 10_000, Math.max(0,remaining-32_000_000));

// H is the subgroup generated by U, D, and lateral half turns.
function quotientMaps(cube) {
  const twist=new Uint16Array(2187), flip=new Uint16Array(2048), slice=new Uint16Array(495);
  const a=new Uint8Array(12);
  for(let i=0;i<twist.length;i++) {
    let bits=i,sum=0,out=0;
    for(let j=6;j>=0;j--){a[j]=bits%3;sum+=a[j];bits=Math.floor(bits/3);}
    a[7]=(3-sum%3)%3;
    for(let j=0;j<7;j++)out=3*out+(a[cube.cp[j]]+cube.co[j])%3;
    twist[i]=out;
  }
  for(let i=0;i<flip.length;i++) {
    let bits=i,last=0,out=0;
    for(let j=10;j>=0;j--){a[j]=bits&1;last^=a[j];bits>>=1;}
    a[11]=last;
    for(let j=0;j<11;j++)out=2*out+(a[cube.ep[j]]^cube.eo[j]);
    flip[i]=out;
  }
  for(let i=0;i<slice.length;i++){
    const bits=masks[i]; let out=0;
    for(let j=0;j<12;j++)out|=((bits>>cube.ep[j])&1)<<j;
    slice[i]=rankMask[out];
  }
  return {twist,flip,slice};
}
const masks=[],rankMask=new Uint16Array(4096);
for(let n=0;n<4096;n++){let x=n,count=0;while(x){x&=x-1;count++;}if(count===4){rankMask[n]=masks.length;masks.push(n);}}
const qkey=(a,b,c)=>(a*2048+b)*495+c;
let sharedEnds;
function endBuffers() {
  if(!sharedEnds) {
    const slots=2**22, words=7716798, cosets=2718650;
    sharedEnds={keys:new Uint32Array(slots),head:new Uint32Array(slots),
      link:new Uint32Array(words),code:new Uint32Array(words),
      unique:new Uint32Array(cosets),active:new Uint32Array(cosets)};
  } else sharedEnds.head.fill(0);
  return sharedEnds;
}
function makeIndex(depth) {
  const next=Array.from({length:7},(_,last)=>Array.from({length:18},(_,m)=>m).filter(m=>{
    const f=Math.floor(m/3);
    return last===6 ? m%3!==1 && f!==0 && f!==3 : f!==last && f!==last-3;
  }));
  // Exact catalog size from the face recurrence.
  let counts=[0,0,0,0,0,0,1],tot=1;
  for(let d=1;d<=depth;d++){
    const v=[0,0,0,0,0,0,0];
    for(let last=0;last<7;last++)for(const m of next[last])v[Math.floor(m/3)]+=counts[last];
    counts=v;tot+=v.reduce((x,y)=>x+y,0);
  }
  const size=2**Math.ceil(Math.log2(tot)), mask=size-1;
  const {keys,head,link,code,unique,active}=endBuffers();
  let used=0,distinct=0;
  const trans=Array.from({length:18},(_,m)=>quotientMaps(new Cube().apply([m])));
  function slot(key){
    let h=Math.imul(key^(key>>>16),0x85ebca6b);
    h=Math.imul(h^(h>>>13),0xc2b2ae35);h=(h^(h>>>16))&mask;
    while(head[h] && keys[h]!==key)h=(h+1)&mask;
    return h;
  }
  function visit(d,a,b,c,last,path) {
    const key=qkey(a,b,c), idx=slot(key),i=++used;
    if(!head[idx]){unique[distinct]=key;active[distinct++]=idx;keys[idx]=key;}
    code[i]=path;link[i]=head[idx];head[idx]=i;
    if(d===depth)return;
    for(const m of next[last]) {
      const t=trans[m];
      visit(d+1,t.twist[a],t.flip[b],t.slice[c],Math.floor(m/3),path*19+m+1);
    }
  }
  visit(0,0,0,rankMask[3840],6,0);
  if(used!==tot)throw Error('word count');
  return {used,distinct,head,link,code,unique,active,slot};
}
function word(code) {
  const seq=[];
  while(code){seq.push(code%19-1);code=Math.floor(code/19);}
  return seq.reverse();
}
function joinView(item,k,index,allowance,bottom,goal) {
  const view=new Cube().apply(rotateMoves(item.forward,orientations[k]));
  const right=quotientMaps(view), {used,distinct,head,link,code,unique,active,slot}=index;
  for(let q=0;q<distinct && remaining>bottom && item.best.length>=goal;q++) {
    remaining--;
    const key=unique[q],t=Math.floor(key/495),c=key%495,b=t%2048,a=Math.floor(t/2048);
    const h=slot(qkey(right.twist[a],right.flip[b],right.slice[c]));
    if(!head[h]) continue;
    for(let yi=head[active[q]];yi;yi=link[yi]) {
      const Y=word(code[yi]);
      for(let wi=head[h];wi;wi=link[wi]){
        if(remaining-bottom<allowance+1 || item.best.length<goal)return;
        remaining--;
        const X=invert(word(code[wi]));
        const M=new Cube().apply(Y).cornerMultiply(view).edgeMultiply(view).apply(X);
        const result=solve(M,{maxLength:item.best.length-1-X.length-Y.length,nodes:allowance,first:true});
        remaining-=result.nodes;
        if(result.moves!==null) {
          const ans=rotateMoves(X.concat(result.moves,Y),undo[k]);
          if(!verified(item.cube,ans))continue;
          accept(item,reduceMoves(ans));
        }
      }
    }
  }
}

const indexCost=3_702_717;
const joinQuota=20_000_000;

const open=cases.filter(c=>c.best.length>=18).sort((a,b)=>b.best.length-a.best.length || a.numericId-b.numericId);
if(open.length) {
  const bottom=remaining-joinQuota;
  remaining-=indexCost;
  const index=makeIndex(6);
  if(index.used!==indexCost)throw Error('catalog count');
  for(const item of open)for(const k of [0,1,3]) {
    if(remaining<=bottom || item.best.length<18)continue;
    const viewFloor=Math.max(bottom,remaining-2_500_000);
    joinView(item,k,index,180,viewFloor,18);
  }
}

runPrefixes('r', singles.slice(0, 16), 19, 750_000, Math.max(0,remaining-36_000_000));
runPrefixes('g', mixedTriples.slice(0,128), 18, 5_000, Math.max(0,remaining-5_000_000), 2_500);
runPrefixes('h', mixedPairs.slice(0,16), 19, 25_000, Math.max(0,remaining-4_000_000));

const alternating=[];
const setups=[0,2,9,11,1,4,7,10,13,16];
for(const a of setups)for(const b of setups)for(const pair of pairs) {
  const [l,r]=pair.moves;
  const moves=[a,l,b,r];
  const faces=moves.map(m=>Math.floor(m/3));
  if(faces.some((f,i)=>i && (f===faces[i-1] || faces[i-1]===f+3)))continue;
  alternating.push({...pair,moves});
}
for(const c of cases)c.alt=0;
runPrefixes('alt',alternating,19,1000,Math.max(0,remaining-24_000_000));
const quarter = m => m % 3 !== 1;
const legal = (p,m) => p === 6 || (Math.floor(m/3) !== p && Math.floor(m/3) !== p-3);
const nextEnds = Array.from({length:7},(_,p) => Array.from({length:18},(_,m)=>m)
  .filter(m=>legal(p,m) && (p!==6 || (quarter(m) && ![0,3].includes(Math.floor(m/3))))));
const extCost=7716797, middleCost=167024, chunkCost=3502;
const FILTER_WORDS = 1 << 19;
function extendedIndex() {
  const possibleSlices = new Uint32Array(FILTER_WORDS);
  const mask=(1<<22)-1;
  const {keys,head,link,code,unique,active}=endBuffers();
  const maps=Array.from({length:18},(_,m)=>quotientMaps(new Cube().apply([m])));
  let used=0,distinct=0;
  function slot(key){
    let h=Math.imul(key^(key>>>16),0x85ebca6b);
    h=Math.imul(h^(h>>>13),0xc2b2ae35);h=(h^(h>>>16))&mask;
    while(head[h] && keys[h]!==key)h=(h+1)&mask;
    return h;
  }
  function visit(d,a,b,c,last,path,allQuarter) {
    const key=qkey(a,b,c), idx=slot(key),i=++used;
    if (!head[idx]) {
      unique[distinct] = key;
      active[distinct++] = idx;
      keys[idx] = key;
      possibleSlices[(a * 2048 + b) & (FILTER_WORDS - 1)] |= 1 << (c & 31);
    }
    code[i]=path;link[i]=head[idx];head[idx]=i;
    if(d===7 || (d===6 && !allQuarter))return;
    for(const m of nextEnds[last]) {
      if(d===6 && !quarter(m))continue;
      const t=maps[m];
      visit(d+1,t.twist[a],t.flip[b],t.slice[c],Math.floor(m/3),path*19+m+1,allQuarter && quarter(m));
    }
  }
  visit(0,0,0,rankMask[3840],6,0,true);
  if(used!==extCost || distinct!==unique.length)throw Error('extended word count');
  return {distinct,head,link,code,unique,active,slot,possibleSlices};
}
const radix=19**3;
function makeChunks() {
  const fc=new Uint8Array(radix*8), ic=new Uint8Array(radix*8);
  const fe=new Uint8Array(radix*12), ie=new Uint8Array(radix*12);
  let count=0;
  function visit(moves,last,path){
    const f=new Cube().apply(moves),i=new Cube().apply(invert(moves));
    fc.set(f.cp,path*8);ic.set(i.cp,path*8);
    fe.set(f.ep,path*12);ie.set(i.ep,path*12);count++;
    if(moves.length<3)for(let m=0;m<18;m++)if(legal(last,m))
      visit(moves.concat(m),Math.floor(m/3),path*19+m+1);
  }
  visit([],6,0);
  if(count!==chunkCost)throw Error('chunk count');
  return {fc,ic,fe,ie};
}
const smaller=new Uint8Array(256*8);
for(let mask=0;mask<256;mask++)for(let n=0;n<8;n++){
  let count=0;for(let i=0;i<n;i++)count+=(mask>>i)&1;
  smaller[mask*8+n]=count;
}
function rankPart(values,base,n) {
  let mask=(1<<n)-1, rank=0;
  for(let i=0;i<n-1;i++){
    const v=values[i+base]-base;
    rank=rank*(n-i)+smaller[mask*8+v];
    mask^=1<<v;
  }
  return rank;
}
const subgroupKey=(cp,ep)=>(rankPart(cp,0,8)*40320+rankPart(ep,0,8))*24+rankPart(ep,8,4);
function middleTable(depth){
  const size=2**(depth===6?18:21), mask=size-1;
  const low=new Uint32Array(size), high=new Uint8Array(size), value=new Uint32Array(size);
  const states={
    size:0,
    slot(key) {
      const lo=key>>>0, hi=Math.floor(key/4294967296);
      let h=lo^Math.imul(hi,0x9e3779b1);
      h=Math.imul(h^(h>>>16),0x85ebca6b);
      h=Math.imul(h^(h>>>13),0xc2b2ae35);h=(h^(h>>>16))&mask;
      while(value[h] && (low[h]!==lo || high[h]!==hi))h=(h+1)&mask;
      return h;
    },
    get(key) {
      const v=value[this.slot(key)];
      return v?v-1:undefined;
    },
    record(key,path) {
      const j=this.slot(key);
      if(!value[j]) {
        low[j]=key>>>0;high[j]=Math.floor(key/4294967296);this.size++;
        value[j]=path+1;
      } else if(path+1<value[j])value[j]=path+1;
    }
  };
  let count=0;
  const moves=Array.from({length:18},(_,m)=>new Cube().apply([m]));
  const cubes=Array.from({length:depth+1},()=>new Cube());
  function visit(d,last,path){
    count++;
    const parent=cubes[d],key=subgroupKey(parent.cp,parent.ep);
    states.record(key,path);
    if(d===depth)return;
    for(const m of setups)if(legal(last,m)){
      const child=cubes[d+1],t=moves[m];
      for(let j=0;j<8;j++)child.cp[j]=parent.cp[t.cp[j]];
      for(let j=0;j<12;j++)child.ep[j]=parent.ep[t.ep[j]];
      visit(d+1,Math.floor(m/3),path*19+m+1);
    }
  }
  visit(0,6,0);
  if(depth===6 && (count!==middleCost || states.size!==146635))throw Error('middle count');
  return {states,count};
}
function composePart(out,n,y0,y1,y2,w0,w1,w2,forward,back,view){
  y0*=n;y1*=n;y2*=n;w0*=n;w1*=n;w2*=n;
  for(let j=0;j<n;j++) {
    const iw=back[w0+back[w1+back[w2+j]]];
    out[j]=forward[y2+forward[y1+forward[y0+view[iw]]]];
  }
}
function exactScan(item,k,inv,ext,index,chunks,middle,bottom,goal){
  const moves=rotateMoves(inv?item.best:invert(item.best),orientations[k]);
  const view=new Cube().apply(moves).apply(ext);
  const right=quotientMaps(view), {distinct,head,link,code,unique,active,slot}=index;
  const cp=new Uint8Array(8),ep=new Uint8Array(12);
  for(let q=0;q<distinct && remaining>bottom && item.best.length>=goal;q++){
    remaining--;
    const key=unique[q],t=Math.floor(key/495),c=key%495,b=t%2048,a=Math.floor(t/2048);
    const twistFlip = right.twist[a] * 2048 + right.flip[b];
    const slice = right.slice[c];
    if (!(index.possibleSlices[twistFlip & (FILTER_WORDS - 1)] & (1 << (slice & 31)))) continue;
    const h = slot(twistFlip * 495 + slice);
    if(!head[h])continue;
    for(let yi=head[active[q]];yi;yi=link[yi]){
      const y=code[yi],y0=y%radix,y1=Math.floor(y/radix)%radix,y2=Math.floor(y/radix**2);
      for(let wi=head[h];wi;wi=link[wi]){
        if(remaining<=bottom || item.best.length<goal)return;
        remaining--;
        const w=code[wi],w0=w%radix,w1=Math.floor(w/radix)%radix,w2=Math.floor(w/radix**2);
        composePart(cp,8,y0,y1,y2,w0,w1,w2,chunks.fc,chunks.ic,view.cp);
        composePart(ep,12,y0,y1,y2,w0,w1,w2,chunks.fe,chunks.ie,view.ep);
        const p=middle.get(subgroupKey(cp,ep));
        if(p===undefined)continue;
        const cand=rotateMoves(reduceMoves(ext.concat(invert(word(w)),invert(word(p)),word(y))),undo[k]);
        accept(item,inv?invert(cand):cand);
      }
    }
  }
}
const longFirst=()=>cases.slice().sort((a,b)=>b.best.length-a.best.length || a.numericId-b.numericId);
const outsideTurns=[17,14,8,5,15,12,6,3];
let extendedKeys, extendedChunks, sevenMiddle;
function firstExtended(index,chunks,middle,bottom) {
  const longer=longFirst().filter(it=>it.best.length>=18);
  for(const k of [0,1,3])for(const it of longer)
    if(remaining>bottom && it.best.length>=18)exactScan(it,k,false,[],index,chunks,middle,bottom,18);
  const targets=cases.filter(it=>it.best.length===17);
  for(const k of [1,3,0])for(const inv of [false,true])for(const m of outsideTurns)
    for(const it of targets)if(remaining>bottom && it.best.length===17)exactScan(it,k,inv,[m],index,chunks,middle,bottom,17);
}
if (cases.some(it=>it.best.length>=17)) {
  const bottom=Math.max(remaining-60000000-FILTER_WORDS,IMPROVEMENT_CAP-660000000);
  if(remaining-bottom>=extCost+middleCost+chunkCost+FILTER_WORDS){
    remaining-=extCost+middleCost+chunkCost+FILTER_WORDS;
    const index=extendedIndex(),chunks=makeChunks(),middle=middleTable(6).states;
    extendedKeys=index.unique;extendedChunks=chunks;
    firstExtended(index,chunks,middle,bottom);
// Extend the solution prefix by DFS, then jump through the end index into H.
const steps=Array.from({length:7},(_,p)=>Array.from({length:18},(_,m)=>m).filter(m=>legal(p,m)));
function bridgeMaps(){
  return Array.from({length:18},(_,m)=>quotientMaps(new Cube().apply([m])));
}
function coordinates(cube) {
  let a=0,b=0,c=0;
  for(let j=0;j<7;j++)a=3*a+cube.co[j];
  for(let j=0;j<11;j++)b=2*b+cube.eo[j];
  for(let j=0;j<12;j++)if(cube.ep[j]>=8)c|=1<<j;
  return [a,b,rankMask[c]];
}
function bridgeScan(it,k,inv,tail,depth,index,middle,maps,bottom,goal) {
  const rotation=orientations[k],view=new Cube().apply(tail)
    .apply(rotateMoves(inv?it.best:invert(it.best),rotation));
  const path=new Int8Array(depth);
  const {head,link,code,slot}=index;
  function visit(d,last,a,b,c){
    remaining--;
    const twistFlip = a * 2048 + b;
    const possible = index.possibleSlices[twistFlip & (FILTER_WORDS - 1)] & (1 << (c & 31));
    const h = possible ? slot(twistFlip * 495 + c) : -1;
    if(h >= 0 && head[h]){
      const front=Array.from(path.subarray(0,d)), partial=view.clone().apply(front);
      for(let j=head[h];j;j=link[j]){
        if(remaining<=bottom || it.best.length<goal)return;
        remaining--;
        const cross=invert(word(code[j])),M=partial.clone().apply(cross);
        const p=middle.get(subgroupKey(M.cp,M.ep));
        if(p!==undefined){
          const answer=rotateMoves(reduceMoves(front.concat(cross,invert(word(p)),tail)),undo[k]);
          accept(it,inv?invert(answer):answer);
        }
      }
    }
    if(d===depth)return;
    for(const m of steps[last]){
      if(remaining<=bottom || it.best.length<goal)return;
      const t=maps[m];path[d]=m;
      visit(d+1,Math.floor(m/3),t.twist[a],t.flip[b],t.slice[c]);
    }
  }
  visit(0,6,...coordinates(view));
}

    const bridgeFloor=Math.max(0,remaining-2_000_000);
    if(cases.some(it=>it.best.length>=17) && remaining-bridgeFloor>=1133168){
      remaining-=1133168;
      const extendedMiddle=middleTable(7);sevenMiddle=extendedMiddle.states;
      if(extendedMiddle.count!==1133168 || extendedMiddle.states.size!==883485)throw Error('middle seven count');
      const maps=bridgeMaps(), order=longFirst().filter(it=>it.best.length>=17);
      for(const k of [0,1,3])for(const inv of [true,false])
        for(const m of [5,8,14,17,3,6,12,15])for(const it of order){
          if(remaining<=bridgeFloor || it.best.length<17)continue;
          bridgeScan(it,k,inv,[m],5,index,extendedMiddle.states,maps,bridgeFloor,17);
        }
    }
  }
}

const deepFloor=Math.max(0,remaining-15_000_000);
for(const it of longFirst()){
  if(it.best.length>=18 && remaining-deepFloor>=15000000)tryView(it,6,15000000,deepFloor);
}
function fullEndKeys(base,maps) {
  const count=base.distinct*18;
  const work=new Uint32Array(count);
  let n=0;
  for(let i=0;i<base.distinct;i++){
    const raw=base.unique[i],c=raw%495,t=Math.floor(raw/495),b=t%2048,a=t>>>11;
    for(const map of maps)work[n++]=qkey(map.twist[a],map.flip[b],map.slice[c]);
  }
  work.sort();
  n=0;
  for(let i=0;i<work.length;i++)if(i===0 || work[i]!==work[i-1])work[n++]=work[i];
  const keys=work.subarray(0,n), starts=new Uint32Array(Math.ceil((2187*2048*495)/1024)+1);
  const flags = base.code.subarray(base.used + 1, base.used + 1 + starts.length);
  if (flags.length !== starts.length) throw Error('range mask capacity');
  let j = 0;
  for (let i = 0; i < starts.length; i++) {
    starts[i] = j;
    let mask = 0;
    while (j < n && (keys[j] >>> 10) === i) {
      mask |= 1 << (keys[j] & 31);
      j++;
    }
    flags[i] = mask;
  }
  function has(key){
    const hi = key >>> 10;
    if (!(flags[hi] & (1 << (key & 31)))) return false;
    const stop = starts[hi+1];
    for(let i=starts[hi];i<stop;i++) if(keys[i]===key)return true;
    return false;
  }
  return {keys,has,visits:2*count+n+starts.length};
}
function getEnds(key,base,maps,out,bottom) {
  out.length=0;
  const {head,link,code,slot}=base;
  if(remaining<=bottom)return;
  remaining--;
  for(let j=head[slot(key)];j;j=link[j]){
    if(remaining<=bottom)return;
    remaining--;out.push(code[j]);
  }
  const c=key%495,t=Math.floor(key/495),b=t%2048,a=t>>>11;
  for(let m=0;m<18;m++){
    if(remaining<=bottom)return;
    remaining--;
    const map=maps[m-m%3+2-m%3];
    const h=slot(qkey(map.twist[a],map.flip[b],map.slice[c]));
    for(let j=head[h];j;j=link[j]){
      if(remaining<=bottom)return;
      remaining--;
      const path=code[j];
      if(path<2476099 || !legal(Math.floor((path%19-1)/3),m))continue;
      out.push(path*19+m+1);
    }
  }
}
function wideView(item,k,rev,base,atlas,maps,chunks,middle,bottom,start,end,outer=[]) {
  const view=new Cube().apply(rotateMoves(rev?item.best:invert(item.best),orientations[k])).apply(outer);
  const right=quotientMaps(view),cp=new Uint8Array(8),ep=new Uint8Array(12);
  const ys=[],ws=[],initial=item.best.length;
  for(let i=start;i<end && remaining>bottom && item.best.length===initial;i++){
    remaining--;
    const key=atlas.keys[i],c=key%495,t=Math.floor(key/495),b=t%2048,a=t>>>11;
    const dest=qkey(right.twist[a],right.flip[b],right.slice[c]);
    if(!atlas.has(dest))continue;
    getEnds(key,base,maps,ys,bottom);getEnds(dest,base,maps,ws,bottom);
    for(const y of ys){
      const y0=y%radix,y1=Math.floor(y/radix)%radix,y2=Math.floor(y/radix**2);
      for(const w of ws){
        if(remaining<=bottom)return;
        remaining--;
        const w0=w%radix,w1=Math.floor(w/radix)%radix,w2=Math.floor(w/radix**2);
        composePart(cp,8,y0,y1,y2,w0,w1,w2,chunks.fc,chunks.ic,view.cp);
        composePart(ep,12,y0,y1,y2,w0,w1,w2,chunks.fe,chunks.ie,view.ep);
        const p=middle.get(subgroupKey(cp,ep));
        if(p===undefined)continue;
        const ans=rotateMoves(reduceMoves(outer.concat(invert(word(w)),invert(word(p)),word(y))),undo[k]);
        if(accept(item,rev?invert(ans):ans))return;
      }
    }
  }
}
// Index shallow source cosets in spare link storage. Word buckets stay in the depth-six index.
function shortSources(base, maps, depth = 4) {
  const keys = base.link.subarray(base.used + 1);
  const seen = new Set();
  function visit(d, twist, flip, slice, last) {
    remaining--;
    const key = qkey(twist, flip, slice);
    if (!seen.has(key)) {
      if (seen.size >= keys.length) throw Error('interior catalog capacity');
      keys[seen.size] = key;
      seen.add(key);
    }
    if (d === depth) return;
    for (const move of nextEnds[last]) {
      const map = maps[move];
      visit(d + 1, map.twist[twist], map.flip[flip], map.slice[slice], Math.floor(move / 3));
    }
  }
  visit(0, 0, 0, rankMask[3840], 6);
  return keys.subarray(0, seen.size);
}
function longestBlock(side) {
  let lo = 0, hi = 0;
  for (let a = 0; a < 3; a++) {
    let start = 0;
    for (let i = 0; i < side.length; i++) {
      if (side[i] % 3 !== 1 && Math.floor(side[i] / 3) % 3 !== a) start = i + 1;
      if (i + 1 - start > hi - lo) { lo = start; hi = i + 1; }
    }
  }
  return [lo, hi];
}
const scanHistory = new Map();
function interiorView(it, k, rev, left, right, depth, base, atlas, maps, short, chunks, middle, floor, exterior) {
  const side = rotateMoves(rev ? invert(it.best) : it.best, orientations[k]);
  const A = exterior ?? side.slice(0,left), B = right ? side.slice(-right) : [];
  if (exterior) {
    scanInterior(it, k, rev, depth, base, atlas, maps, short, chunks, middle, floor, side, A, B, exterior);
    return;
  }
  // The cubie state represented by the whole solution is invariant under a
  // shortening. Identical ends in this frame give the same residual and
  // candidate sequence. The acceptance threshold can only become stricter.
  const key = [it.id,k,Number(rev),depth,A.join('.'),B.join('.')].join('/');
  const previous = scanHistory.get(key);
  const start = remaining, allowance = start - floor, length = it.best.length;
  if (previous && (previous.complete || previous.visits >= allowance)) {
    reserve(Math.min(allowance, previous.visits));
    return;
  }
  scanInterior(it, k, rev, depth, base, atlas, maps, short, chunks, middle, floor, side, A, B);
  if (it.best.length === length)
    scanHistory.set(key, {visits:start-remaining, complete:remaining>floor});
}
function scanInterior(it, k, rev, depth, base, atlas, maps, short, chunks, middle, floor, side, A, B, exterior) {
  let view, T, step, second, third;
  if (exterior) {
    const index = 2*k + Number(rev);
    it.exteriorRoots ??= [];
    if (!it.exteriorRoots[index]) {
      const origin = new Cube().apply(invert(side));
      it.exteriorRoots[index] = {origin, transform:quotientMaps(origin)};
    }
    const root = it.exteriorRoots[index];
    view = root.origin.clone().apply(A);
    T = root.transform;
    step = maps[A[0]];
    if (A.length >= 2) second = maps[A[1]];
    if (A.length === 3) third = maps[A[2]];
  } else {
    view = new Cube().apply(B).apply(invert(side)).apply(A);
    T = quotientMaps(view);
  }
  const cp = new Uint8Array(8), ep = new Uint8Array(12), ws = [];
  const shallow = depth < 6, count = shallow ? short.length : base.distinct;
  const limit = 19 ** depth;
  for (let i = 0; i < count && remaining > floor; i++) {
    remaining--;
    const key = shallow ? short[i] : base.unique[i], t = Math.floor(key / 495);
    let a=T.twist[t >>> 11], b=T.flip[t % 2048], c=T.slice[key % 495];
    if (step) { a=step.twist[a]; b=step.flip[b]; c=step.slice[c]; }
    if (second) { a=second.twist[a]; b=second.flip[b]; c=second.slice[c]; }
    if (third) { a=third.twist[a]; b=third.flip[b]; c=third.slice[c]; }
    const dest = qkey(a,b,c);
    if (!atlas.has(dest)) continue;
    getEnds(dest, base, maps, ws, floor);
    if (remaining <= floor) return;
    remaining--;
    const slot = shallow ? base.slot(key) : base.active[i];
    for (let j = base.head[slot]; j; j = base.link[j]) {
      if (remaining <= floor) return;
      remaining--;
      const y = base.code[j];
      if (y >= limit) continue;
      const y0 = y % radix, y1 = Math.floor(y/radix) % radix, y2 = Math.floor(y/radix**2);
      for (const w of ws) {
        if (remaining <= floor) return;
        remaining--;
        const w0 = w % radix, w1 = Math.floor(w/radix) % radix, w2 = Math.floor(w/radix**2);
        composePart(cp,8,y0,y1,y2,w0,w1,w2,chunks.fc,chunks.ic,view.cp);
        composePart(ep,12,y0,y1,y2,w0,w1,w2,chunks.fe,chunks.ie,view.ep);
        const p = middle.get(subgroupKey(cp,ep));
        if (p === undefined) continue;
        const found = reduceMoves(A.concat(invert(word(w)),invert(word(p)),word(y),B));
        if (found.length >= it.best.length) continue;
        const answer = rotateMoves(found,undo[k]);
        if (accept(it,rev ? invert(answer) : answer)) return;
      }
    }
  }
}

function finishInterior(base, atlas, maps, chunks, middle, quota = 6_500_000) {
  const order = longFirst();
  const floor = Math.max(0, remaining - quota);
  if (order[0].best.length < 17 || remaining - floor < 20_781) return;

  const short = shortSources(base, maps);
  const seen = new Set();
  function trySplit(item, reverse, leftMax, rightMax, depth, frames, allowance) {
    const side = reverse ? invert(item.best) : item.best;
    const [start, end] = longestBlock(side);
    const left = Math.min(leftMax, start);
    const right = Math.min(rightMax, side.length - end);
    for (const frame of frames) {
      if (item.best.length !== side.length || remaining <= floor) break;
      const key = [item.id, side.length, reverse, frame, left, right, depth].join('/');
      if (seen.has(key)) continue;
      seen.add(key);
      const bottom = Math.max(floor, remaining - allowance);
      interiorView(item, frame, reverse, left, right, depth, base, atlas, maps, short, chunks, middle, bottom);
    }
  }
  for (const [left, right] of [[0, 0], [3, 0], [0, 3], [1, 1]]) {
    for (const item of order) for (const reverse of [false, true]) {
      if (item.best.length >= 17 && remaining > floor)
        trySplit(item, reverse, left, right, 4, [0, 1, 3], 90_000);
    }
  }
  for (const item of order) for (const reverse of [true, false]) {
    if (item.best.length >= 18 && remaining > floor)
      trySplit(item, reverse, 0, 0, 6, [2, 4, 5], 950_000);
  }
}

const HARD_CUBES = 3;
const HARD_MIN_HTM = 18;
const HARD_SCAN_NODES = 13_000_000;
const HARD_FRAME_NODES = 1_900_000;
const PROMOTION_NODES = HARD_FRAME_NODES;
const RESCUE_MIN_HTM = 20;
const RESCUE_NODES = 8_000_000;
const FINAL_INTERIOR_NODES = 950_000;
const FINAL_FRAME_NODES = 6_500_000;
const ROTATED_FRAME_NODES = 6_500_000;
const ROTATED_JOB_NODES = 300_000;

function hardTargets() {
  return longFirst().filter(it => it.best.length >= HARD_MIN_HTM).slice(0, HARD_CUBES);
}
function finishHard(base, atlas, maps, chunks, middle, order) {
  const floor = Math.max(0, remaining - HARD_SCAN_NODES);
  const groups = new Map();
  for (const it of order) {
    const length = it.best.length;
    if (!groups.has(length)) groups.set(length, []);
    groups.get(length).push(it);
  }
  const byLength = Array.from(groups.values()).reverse();
  for (const reverse of [false, true]) for (const frame of [0, 1, 3]) {
    const frameCredit = remaining - floor;
    if (frameCredit <= 0) return;
    // Each starting length may use the credit present when this frame began.
    for (const group of byLength) {
      const groupFloor = Math.max(0, remaining - frameCredit);
      for (const it of group) {
        if (remaining <= groupFloor) break;
        if (it.best.length < HARD_MIN_HTM) continue;
        const bottom = Math.max(groupFloor, remaining - HARD_FRAME_NODES);
        interiorView(it, frame, reverse, 0, 0, 6, base, atlas, maps, null, chunks, middle, bottom);
      }
    }
  }
}

function searchPromoted(original, base, atlas, maps, chunks, middle) {
  const promoted = hardTargets().filter(it => !original.includes(it));
  if (!promoted.length) return;
  promoted.sort((a, b) => a.best.length - b.best.length || a.numericId - b.numericId);
  const floor = Math.max(0, remaining - PROMOTION_NODES);
  for (const reverse of [false, true]) for (const frame of [0, 1, 3]) {
    for (const it of promoted) {
      if (remaining <= floor) return;
      interiorView(it, frame, reverse, 0, 0, 6, base, atlas, maps, null, chunks, middle, floor);
    }
  }
}

function finalFrames(base, atlas, maps, chunks, middle, views, quota, perJob) {
  const order = longFirst().filter(it => it.best.length >= HARD_MIN_HTM);
  const floor = Math.max(0, remaining - quota);
  for (const [frame, reverse] of views) {
    for (const it of order) {
      if (remaining <= floor) return;
      if (it.best.length < HARD_MIN_HTM) continue;
      const bottom = Math.max(floor, remaining - perJob);
      interiorView(it, frame, reverse, 0, 0, 6, base, atlas, maps, null, chunks, middle, bottom);
    }
  }
}

// Spend the released visits on new endpoint words, independent of the
// incumbent's first turn. Every axis/direction is tried across the live list.
function spendReserve(base, atlas, maps, chunks, middle) {
  const bottom = remaining;
  remaining += reserved;
  reserved = 0;
  if (remaining - bottom < 117 || !cases.some(it => it.best.length >= 17)) return;
  const turns = [3,6,0,4,7,1,5,8,2,12,15,9,13,16,10,14,17,11];
  const singles = turns.map(m => [m]), pairs = [];
  for (let offset = 1; offset <= turns.length; offset++) for (let i = 0; i < turns.length; i++) {
    const a = turns[i], b = turns[(i+offset)%turns.length];
    if (legal(Math.floor(a/3),b)) pairs.push([a,b]);
  }
  const triples = [];
  for (let offset = 1; offset <= turns.length; offset++) for (const pair of pairs) {
    const last = pair[1], next = turns[(turns.indexOf(last)+offset)%turns.length];
    if (legal(Math.floor(last/3),next)) triples.push([...pair,next]);
  }
  function pass(minLength, depth, ends, perJob, limit, targets) {
    const order = longFirst().filter(it => it.best.length >= minLength && (!targets || targets.has(it)));
    const floor = Math.max(bottom, remaining - limit);
    if (!order.length || remaining <= floor) return;
    // The spare link region can hold one shallow catalog at a time.
    const setup = [0,9,117,1557,20781,277389,0][depth];
    if (remaining-floor < setup) return;
    const short = depth < 6 ? shortSources(base, maps, depth) : null;
    for (const outside of ends) for (const frame of [0,1,3]) for (const reverse of [false,true]) {
      for (const it of order) {
        if (remaining <= floor) return;
        if (it.best.length < minLength) continue;
        interiorView(it, frame, reverse, 0, 0, depth, base, atlas, maps, short,
          chunks, middle, Math.max(floor,remaining-perJob), outside);
      }
    }
  }
  const initial = cases.map(it => it.best);
  pass(17, 3, pairs, 60_000, 4_000_000);
  const shallowHit = cases.some((it,i) => it.best !== initial[i]);
  const hard = new Set(cases.filter(it => it.best.length >= 19));
  pass(19, 5, singles, 130_000, 2_000_000);
  const deep = () => pass(18, 6, singles, 200_000, 10_000_000, hard);
  const outside = () => pass(17, 2, triples, 60_000, 12_000_000);
  if (shallowHit && cases.some(it => it.best.length >= 19)) {
    outside();
    deep();
  } else {
    deep();
    outside();
  }
}

function closingSearch() {
  const entry=remaining;
  const quota=Math.min(entry, 93_000_000);
  const bottom=entry-quota;
  if(!extendedKeys || !sevenMiddle || !extendedChunks || quota<63000000)return;
  const smallKeys=extendedKeys.slice();
  remaining-=smallKeys.length;
  const base=makeIndex(6),maps=Array.from({length:18},(_,m)=>quotientMaps(new Cube().apply([m])));
  const atlas=fullEndKeys(base,maps);
  remaining-=base.used+atlas.visits;
  const cur=longFirst();
  function scan(it,k,rev,peel,short){
    if(remaining<=bottom)return;
    const S=rev?invert(it.best):it.best;
    const outer=peel?rotateMoves(S.slice(0,1),orientations[k]):[];
    const viewAtlas=short?{keys:smallKeys,has:atlas.has}:atlas;
    wideView(it,k,rev,base,viewAtlas,maps,extendedChunks,sevenMiddle,bottom,0,viewAtlas.keys.length,outer);
  }
  for(const it of cur)if(it.best.length===17)scan(it,3,true,false,true);
  for(const k of [1,0,3])for(const rev of [false,true]){
    for(const it of cur)if(it.best.length>=18)scan(it,k,rev,true,false);
    for(const it of cur)if(it.best.length===17)scan(it,k,rev,false,true);
  }
  finishInterior(base, atlas, maps, extendedChunks, sevenMiddle);
  const original = hardTargets();
  finishHard(base, atlas, maps, extendedChunks, sevenMiddle, original);
  searchPromoted(original, base, atlas, maps, extendedChunks, sevenMiddle);
  return () => {
    finishInterior(base, atlas, maps, extendedChunks, sevenMiddle, FINAL_INTERIOR_NODES);
    const finalViews = [true, false].flatMap(reverse =>
      [2, 4, 5].map(frame => [frame, reverse]));
    finalFrames(base, atlas, maps, extendedChunks, sevenMiddle, finalViews, FINAL_FRAME_NODES, 950_000);
    const rotatedViews = Array.from({length: 18}, (_, i) => i + 6)
      .flatMap(frame => [[frame, true], [frame, false]]);
    finalFrames(base, atlas, maps, extendedChunks, sevenMiddle, rotatedViews, ROTATED_FRAME_NODES, ROTATED_JOB_NODES);
    spendReserve(base, atlas, maps, extendedChunks, sevenMiddle);
  };
}
const finalCleanup = closingSearch();

const longest = longFirst()[0];
if (longest.best.length >= RESCUE_MIN_HTM) tryView(longest, 0, RESCUE_NODES);
finalCleanup?.();
remaining += reserved; // Also return unspent credit if closing was skipped.

console.error('improvementNodes', IMPROVEMENT_CAP - remaining);
} catch (error) { console.error(error); }
