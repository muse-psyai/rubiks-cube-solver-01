// Derived from make.fun's two-phase 1.0.0 (MIT), itself derived from cubejs 1.3.2 (MIT).
// New work Copyright (c) 2026. Licensed under the MIT License; see LICENSE and NOTICE.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Cube, moveName, parseMoves } from './cube.mjs';
import { initTables, solve, bridgePriority, atlasEndpoint, phaseSliceRanks, searchEndpoint, rankEndpoints, rankLongEndpoints } from './twophase.mjs';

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
// Split the seven independent ternary digits. Each source digit contributes
// to one output place, including the eighth corner fixed by the twist sum.
const lastTwist = Uint8Array.from({length:2187}, (_,i)=>{
  let sum=0;
  for (;i;i=Math.floor(i/3)) sum+=i%3;
  return (3-sum%3)%3;
});
function quotientMaps(cube) {
  const twist=new Uint16Array(2187),flip=new Uint16Array(2048),slice=new Uint16Array(495);
  const contribution=new Uint16Array(24);
  let place=729;
  for(let j=0;j<7;j++,place/=3){
    for(let v=0;v<3;v++)contribution[3*cube.cp[j]+v]=place*((v+cube.co[j])%3);
  }
  const high=new Uint16Array(27),low=new Uint16Array(81);
  for(let i=0;i<27;i++)high[i]=contribution[Math.floor(i/9)]+contribution[3+Math.floor(i/3)%3]+contribution[6+i%3];
  for(let i=0;i<81;i++)low[i]=contribution[9+Math.floor(i/27)]+contribution[12+Math.floor(i/9)%3]+contribution[15+Math.floor(i/3)%3]+contribution[18+i%3];
  for(let i=0;i<2187;i++)twist[i]=high[Math.floor(i/81)]+low[i%81]+contribution[21+lastTwist[i]];

  const edgeBits=new Uint16Array(12);
  for(let j=0;j<11;j++){
    edgeBits[cube.ep[j]]=1<<(10-j);
    flip[0]|=cube.eo[j]<<(10-j);
  }
  for(let i=1;i<2048;i++){
    const bit=i&-i;
    flip[i]=flip[i^bit]^edgeBits[10-(31-Math.clz32(bit))]^edgeBits[11];
  }
  for(let i=0;i<slice.length;i++){
    const bits=masks[i];let out=0;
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
// Split an eight-piece Lehmer rank after four entries. The remaining rank
// depends only on the relative order of the last four pieces.
const prefixRank = new Uint16Array(4096), suffixRank = new Uint8Array(4096);
for (let code = 0; code < 4096; code++) {
  let used = 0, prefix = 0, suffix = 0;
  for (let j = 0; j < 4; j++) {
    const v = (code >>> (3*j)) & 7;
    prefix = (8 - j)*prefix + smaller[((255 ^ used) << 3) + v];
    let lower = 0;
    for (let k = j + 1; k < 4; k++) if (((code >>> (3*k)) & 7) < v) lower++;
    suffix = (4 - j)*suffix + lower;
    used |= 1 << v;
  }
  prefixRank[code] = 24*prefix;
  suffixRank[code] = suffix;
}
function packFour(p, i) {
  return p[i] | (p[i+1]<<3) | (p[i+2]<<6) | (p[i+3]<<9);
}
function subgroupKey(cp, ep) {
  const corners = prefixRank[packFour(cp, 0)] + suffixRank[packFour(cp, 4)];
  const edges = prefixRank[packFour(ep, 0)] + suffixRank[packFour(ep, 4)];
  const slice = (ep[8]-8) | ((ep[9]-8)<<3) | ((ep[10]-8)<<6) | ((ep[11]-8)<<9);
  return (corners*40320 + edges)*24 + suffixRank[slice];
}
function middleTable(depth){
  const size=2**(depth===6?18:21), mask=size-1;
  const low=new Uint32Array(size), high=new Uint8Array(size), value=new Uint32Array(size);
  const cornerSlices=new Uint32Array(40320);
  const states={cornerSlices,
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
      cornerSlices[Math.floor(key/(24*40320))] |= 1<<(key%24);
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
// The zero chunk is the identity permutation. Shallow source catalogs
// and six-turn crossings often leave the leading chunks empty.
function composePart(out,n,y0,y1,y2,w0,w1,w2,forward,back,view){
  y0*=n;y1*=n;y2*=n;w0*=n;w1*=n;w2*=n;
  if(!y1 && !y2 && !w2){
    for(let j=0;j<n;j++)out[j]=forward[y0+view[back[w0+back[w1+j]]]];
    return;
  }
  if(!y2 && !w2){
    for(let j=0;j<n;j++)out[j]=forward[y1+forward[y0+view[back[w0+back[w1+j]]]]];
    return;
  }
  if(!y1 && !y2){
    for(let j=0;j<n;j++)out[j]=forward[y0+view[back[w0+back[w1+back[w2+j]]]]];
    return;
  }
  for(let j=0;j<n;j++){
    const iw=back[w0+back[w1+back[w2+j]]];
    out[j]=forward[y2+forward[y1+forward[y0+view[iw]]]];
  }
}

// Every entry sets a bit for its exact corner permutation and slice rank.
// A zero row allows the edge permutation composition to be skipped entirely.
function joinLookup(middle,cp,ep,y0,y1,y2,w0,w1,w2,chunks,viewCP,viewEP) {
  composePart(cp,8,y0,y1,y2,w0,w1,w2,chunks.fc,chunks.ic,viewCP);
  const corners=prefixRank[packFour(cp,0)]+suffixRank[packFour(cp,4)];
  const mask=middle.cornerSlices[corners];
  if(!mask)return undefined;
  composePart(ep,12,y0,y1,y2,w0,w1,w2,chunks.fe,chunks.ie,viewEP);
  const slice=suffixRank[(ep[8]-8)|((ep[9]-8)<<3)|((ep[10]-8)<<6)|((ep[11]-8)<<9)];
  if(!(mask & (1<<slice)))return undefined;
  const edges=prefixRank[packFour(ep,0)]+suffixRank[packFour(ep,4)];
  return middle.get((corners*40320+edges)*24+slice);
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
        const p=joinLookup(middle,cp,ep,y0,y1,y2,w0,w1,w2,chunks,view.cp,view.ep);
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
// Group depth-six cosets by twist. A turn permutes twists, so one small
// bitmap can collect all destinations for a single output twist at a time.
function sortedDestinations(base, maps) {
  const columns = 2048 * 495, offsets = new Uint32Array(2188);
  for (let i = 0; i < base.distinct; i++) offsets[Math.floor(base.unique[i] / columns) + 1]++;
  for (let t = 1; t < offsets.length; t++) offsets[t] += offsets[t - 1];
  const write = offsets.slice(), residues = new Uint32Array(base.distinct);
  for (let i = 0; i < base.distinct; i++) {
    const key = base.unique[i], twist = Math.floor(key / columns);
    residues[write[twist]++] = key - twist * columns;
  }
  const bits = new Uint32Array(columns / 32);
  const keys = new Uint32Array(base.distinct * 18);
  let used = 0;
  for (let twist = 0; twist < 2187; twist++) {
    for (let m = 0; m < 18; m++) {
      const inverse = m - m % 3 + 2 - m % 3;
      const source = maps[inverse].twist[twist];
      const {flip, slice} = maps[m];
      for (let i = offsets[source]; i < offsets[source + 1]; i++) {
        const r = residues[i], dest = flip[Math.floor(r / 495)] * 495 + slice[r % 495];
        bits[dest >>> 5] |= 1 << (dest & 31);
      }
    }
    for (let j = 0; j < bits.length; j++) {
      let mask = bits[j];
      while (mask) {
        const low = mask & -mask;
        keys[used++] = twist * columns + 32 * j + 31 - Math.clz32(low);
        mask ^= low;
      }
      bits[j] = 0;
    }
  }
  return keys.subarray(0, used);
}

function fullEndKeys(base,maps) {
  // The lower six twist bits, all flip bits and five slice bits index a
  // necessary condition for membership. Use spare space in the catalog.
  const countWords=1<<17;
  const occupied=base.active.subarray(base.distinct,base.distinct+countWords);
  if(occupied.length!==countWords)throw Error('quotient filter capacity');
  occupied.fill(0);
  for(let i=0;i<base.distinct;i++){
    const k=base.unique[i];
    occupied[Math.floor(k/495)&(countWords-1)] |= 1<<(k%495&31);
  }
  base.occupied=occupied;
  // The 18 inverse neighbors are read together for one source coordinate.
  const nextTwist = new Uint32Array(2187*18);
  const nextFlip = new Uint16Array(2048*18), nextSlice = new Uint16Array(495*18);
  for (let m=0;m<18;m++) {
    const back = maps[m-m%3+2-m%3];
    for (let t=0;t<2187;t++) nextTwist[18*t+m] = 2048*back.twist[t];
    for (let f=0;f<2048;f++) nextFlip[18*f+m] = back.flip[f];
    for (let i=0;i<495;i++) nextSlice[18*i+m] = back.slice[i];
  }
  base.neighbors = {nextTwist,nextFlip,nextSlice};

  const count=base.distinct*18,keys=sortedDestinations(base,maps);
  const starts=new Uint32Array(Math.ceil(2187*2048*495/1024)+1);
  const flags=base.code.subarray(base.used+1,base.used+1+starts.length);
  if(flags.length!==starts.length)throw Error('range mask capacity');
  flags.fill(0);
  let used=0,last=-1;
  for(const key of keys){
    const block=key>>>5;
    if(block!==last){flags[key>>>10]|=1<<(block&31);used++;last=block;}
  }
  const spare=new Uint32Array(keys.buffer,keys.byteOffset+keys.byteLength);
  const bits=spare.length>=used?spare.subarray(0,used):new Uint32Array(used);
  let i=0,j=0;
  for(let page=0;page<starts.length;page++){
    starts[page]=j;
    while(i<keys.length && (keys[i]>>>10)===page){
      const block=keys[i]>>>5;let value=0;
      do { value|=1<<(keys[i++]&31); } while(i<keys.length && (keys[i]>>>5)===block);
      bits[j++]=value;
    }
  }
  function has(key){
    const page=key>>>10,mask=flags[page],bit=1<<((key>>>5)&31);
    if(!(mask&bit))return false;
    let v=mask&(bit-1);
    v-= (v>>>1)&0x55555555;
    v=(v&0x33333333)+((v>>>2)&0x33333333);
    const n=Math.imul((v+(v>>>4))&0x0f0f0f0f,0x01010101)>>>24;
    return Boolean(bits[starts[page]+n]&(1<<(key&31)));
  }
  return {keys,has,visits:2*count+keys.length+starts.length};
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
  const packed=Math.floor(key/495), c=18*(key%495), b=18*(packed%2048), a=18*(packed>>>11);
  const {nextTwist,nextFlip,nextSlice}=base.neighbors;
  for(let m=0;m<18;m++){
    if(remaining<=bottom)return;
    remaining--;
    const tf=nextTwist[a+m]+nextFlip[b+m], slice=nextSlice[c+m];
    if(!(base.occupied[tf&131071] & (1<<(slice&31))))continue;
    const h=slot(tf*495+slice);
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
        const p=joinLookup(middle,cp,ep,y0,y1,y2,w0,w1,w2,chunks,view.cp,view.ep);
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
// Only the v16 bank uses these jumps. Its original windows continue to see
// every logical visit. The second bank receives the physical saving later.
const shortJumps = [null, null, new Map(), new Map()];
let savedJumps = 0;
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
    const jumps = exterior && shortJumps[depth];
    let j = base.head[slot];
    while (j) {
      if (remaining <= floor) return;
      const y = base.code[j];
      if (jumps && y >= limit) {
        const hit = jumps.get(j);
        if (hit) {
          const debit = Math.min(hit.count, remaining - floor);
          remaining -= debit;
          savedJumps += debit - 1;
          j = hit.next;
        } else {
          const first = j, start = remaining;
          do {
            remaining--;
            j = base.link[j];
          } while (j && remaining > floor && base.code[j] >= limit);
          if (!j || base.code[j] < limit)
            jumps.set(first, { count: start - remaining, next: j });
        }
        continue;
      }
      remaining--;
      j = base.link[j];
      if (y >= limit) continue;
      const y0 = y % radix, y1 = Math.floor(y/radix) % radix, y2 = Math.floor(y/radix**2);
      for (const w of ws) {
        if (remaining <= floor) return;
        remaining--;
        const w0 = w % radix, w1 = Math.floor(w/radix) % radix, w2 = Math.floor(w/radix**2);
        const p=joinLookup(middle,cp,ep,y0,y1,y2,w0,w1,w2,chunks,view.cp,view.ep);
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

// Shallow source catalog. Reverse DFS insertion reproduces the subsequence
// of the depth-six linked list that satisfies the source-length restriction.
function tailCatalog(maps, depth) {
  const slots = new Map(), keys = [], heads = [];
  const size = [1, 9, 117, 1557, 20781, 277389][depth];
  const next = new Uint32Array(size + 1), codes = new Uint32Array(size + 1);
  let used = 0;
  function visit(d, a, b, c, last, path) {
    remaining--;
    const key = qkey(a, b, c);
    let slot = slots.get(key);
    if (slot === undefined) {
      slot = keys.length;
      slots.set(key, slot);
      keys.push(key);
      heads.push(0);
    }
    const j = ++used;
    next[j] = heads[slot];
    heads[slot] = j;
    codes[j] = path;
    if (d === depth) return;
    for (const m of nextEnds[last]) {
      const t = maps[m];
      visit(d + 1, t.twist[a], t.flip[b], t.slice[c], Math.floor(m / 3), path * 19 + m + 1);
    }
  }
  visit(0, 0, 0, rankMask[3840], 6, 0);
  if (used !== size) throw Error('source count');
  return {keys, heads, next, codes};
}
// The quotient maps carry orientation. Only the two resulting permutations
// are needed when joining candidates against the subgroup table.
const joiningCorners = new Uint8Array(8), joiningEdges = new Uint8Array(12);
const targetCorners = new Uint8Array(8), targetEdges = new Uint8Array(12);
const destinationWords = [];

function tailJob(item, frame, reverse, outside, catalog, base, atlas, maps, chunks, middle, floor) {
  const viewId = 2 * frame + Number(reverse);
  item.exteriorRoots ??= [];
  if (!item.exteriorRoots[viewId]) {
    const side = rotateMoves(reverse ? invert(item.best) : item.best, orientations[frame]);
    const origin = new Cube().apply(invert(side));
    item.exteriorRoots[viewId] = {origin, transform: quotientMaps(origin)};
  }
  const {origin, transform} = item.exteriorRoots[viewId];
  const first = maps[outside[0]], second = maps[outside[1]];
  const third = maps[outside[2]], fourth = maps[outside[3]];
  const fifth = maps[outside[4]];
  let needsProduct = true;
  for (let i = 0; i < catalog.keys.length && remaining > floor; i++) {
    remaining--;
    const key = catalog.keys[i], packed = Math.floor(key / 495);
    let twist = first.twist[transform.twist[packed >>> 11]];
    let flip = first.flip[transform.flip[packed % 2048]];
    let slice = first.slice[transform.slice[key % 495]];
    if (second) {
      twist = second.twist[twist];
      flip = second.flip[flip];
      slice = second.slice[slice];
    }
    if (third) {
      twist = third.twist[twist];
      flip = third.flip[flip];
      slice = third.slice[slice];
    }
    if (fourth) {
      twist = fourth.twist[twist];
      flip = fourth.flip[flip];
      slice = fourth.slice[slice];
      if (fifth) {
        twist=fifth.twist[twist]; flip=fifth.flip[flip]; slice=fifth.slice[slice];
      }
    }
    const dest = qkey(twist, flip, slice);
    if (!atlas.has(dest)) continue;
    getEnds(dest, base, maps, destinationWords, floor);
    if (remaining <= floor) return;
    remaining--;
    for (let j = catalog.heads[i]; j; j = catalog.next[j]) {
      if (remaining <= floor) return;
      remaining--;
      const y = catalog.codes[j];
      const y0 = y % radix, y1 = Math.floor(y / radix) % radix, y2 = Math.floor(y / radix**2);
      if (needsProduct && destinationWords.length) {
        outside.permutation ??= new Cube().apply(outside);
        const permutation = outside.permutation;
        for (let k = 0; k < 8; k++) targetCorners[k] = origin.cp[permutation.cp[k]];
        for (let k = 0; k < 12; k++) targetEdges[k] = origin.ep[permutation.ep[k]];
        needsProduct = false;
      }
      for (const w of destinationWords) {
        if (remaining <= floor) return;
        remaining--;
        const w0 = w % radix, w1 = Math.floor(w / radix) % radix, w2 = Math.floor(w / radix**2);
        const p=joinLookup(middle,joiningCorners,joiningEdges, y0,y1,y2, w0,w1,w2,chunks,targetCorners,targetEdges);
        if (p === undefined) continue;
        const found = reduceMoves(outside.concat(invert(word(w)), invert(word(p)), word(y)));
        if (found.length >= item.best.length) continue;
        const answer = rotateMoves(found, undo[frame]);
        if (accept(item, reverse ? invert(answer) : answer)) return;
      }
    }
  }
}

// Enumerate destinations in a common deterministic order for each late pass.
function* tailEndpoints(kind) {
  const turns = [3,6,0,4,7,1,5,8,2,12,15,9,13,16,10,14,17,11];
  if (kind === 'single') {
    for (const m of turns) yield [m];
    return;
  }
  function* extend(words) {
    for (let offset = 1; offset <= turns.length; offset++) {
      for (const word of words) {
        const last = word[word.length - 1];
        const next = turns[(turns.indexOf(last) + offset) % turns.length];
        if (legal(Math.floor(last / 3), next)) yield [...word, next];
      }
    }
  }
  const pairs = [...extend(turns.map(m => [m]))];
  if (kind === 'pair') {
    yield* pairs.reverse();
    return;
  }
  const triples = [...extend(pairs)];
  if (kind === 'triple') yield* triples.reverse();
  else yield* extend(triples);
}

function runTailPass(base, atlas, maps, chunks, middle, bottom, kind, depth, minLength, quota) {
  const order = longFirst().filter(it => it.best.length >= minLength);
  if (!order.length) return true;
  const floor = Math.max(bottom, remaining - quota);
  const setup = [1, 9, 117, 1_557, 20_781, 277_389][depth];
  if (remaining - floor < setup) return false;
  const cat = tailCatalog(maps, depth);
  for (const outside of tailEndpoints(kind)) {
    for (const frame of [0,1,3]) for (const reverse of [false,true]) {
      for (const it of order) {
        if (remaining <= floor) return remaining > bottom;
        if (it.best.length < minLength) continue;
        tailJob(it, frame, reverse, outside, cat, base, atlas, maps, chunks, middle,
          Math.max(floor, remaining - 90_000));
      }
    }
  }
  return remaining > bottom;
}

function latePhase(bottom, quota) {
  const floor = Math.max(bottom, remaining - quota);
  const order = longFirst().filter(it => it.best.length >= 18);
  for (const k of [0,1,3]) for (const reverse of [false,true]) {
    for (const it of order) {
      if (remaining - floor < 2_000_000) return;
      if (it.best.length < 18) continue;
      const view = new Cube().apply(rotateMoves(reverse ? it.best : invert(it.best), orientations[k]));
      const result = solve(view, {maxLength: it.best.length - 1, nodes: 2_000_000, late: true});
      remaining -= result.nodes;
      if (result.moves) {
        const mapped = rotateMoves(result.moves, undo[k]);
        accept(it, reverse ? invert(mapped) : mapped);
      }
    }
  }
}

function secondBank(base, atlas, maps, chunks, middle) {
  remaining += savedJumps;
  savedJumps = 0;
  const bottom = Math.max(IMPROVEMENT_CAP - 881_150_000, remaining - 88_000_000);
  if (!runTailPass(base, atlas, maps, chunks, middle, bottom, 'pair', 3, 16, 15_000_000)) return;
  if (!runTailPass(base, atlas, maps, chunks, middle, bottom, 'single', 4, 16, 14_000_000)) return;
  if (!runTailPass(base, atlas, maps, chunks, middle, bottom, 'four', 2, 18, 12_000_000)) return;
  if (!runTailPass(base, atlas, maps, chunks, middle, bottom, 'triple', 3, 18, 16_000_000)) return;
  if (!runTailPass(base, atlas, maps, chunks, middle, bottom, 'single', 5, 18, 14_000_000)) return;
  latePhase(bottom, 24_000_000);
}

// The flat-order probe queues the same first 768 canonical words in each
// view. Generate this common sequence once and share it across views.
function* lexicalEndpoints(width) {
  let emitted = 0;
  function* walk(code, length, previous) {
    if (length === width) {
      emitted++;
      yield word(code);
      return;
    }
    for (let m = 0; m < 18 && emitted < 768; m++) {
      if (legal(previous,m)) yield* walk(code * 19 + m + 1, length + 1, Math.floor(m / 3));
    }
  }
  yield* walk(0, 0, 6);
}

// Store the four-turn endpoint codes, then alternate the backward traversal
// with a coprime stride through the same ordered list.
function* diverseEndpoints(kind) {
  const codes = Array.from(tailEndpoints(kind), moves => {
    let code = 0;
    for (const m of moves) code = 19 * code + m + 1;
    return code;
  });
  const size = codes.length;
  let stride = Math.floor(size / 3);
  for (let i = 0; i < size; i++) {
    yield word(codes[size - i - 1]);
    yield word(codes[stride]);
    stride = (stride + 1009) % size;
  }
}

function orderedPass(base, atlas, maps, chunks, middle, bottom, kind, depth, minLength, quota, mode) {
  const order = longFirst().filter(it => it.best.length >= minLength);
  const floor = Math.max(bottom, remaining - quota);
  const price = [1, 9, 117, 1557, 20781, 277389][depth];
  if (!order.length || remaining - floor < price) return;
  const catalog = tailCatalog(maps, depth);
  const frameList = mode === 'rotations' ? Array.from({length: 24}, (_, frame) => frame) : [0,1,3];
  const endpoints = mode === 'lexical' ? lexicalEndpoints(kind === 'triple' ? 3 : 4)
    : mode === 'rotations' ? tailEndpoints(kind) : diverseEndpoints(kind);
  for (const outside of endpoints) for (const frame of frameList) for (const reverse of [false,true]) {
    for (const item of order) {
      if (remaining <= floor) return;
      if (item.best.length < minLength) continue;
      tailJob(item, frame, reverse, outside, catalog, base, atlas, maps, chunks, middle,
        Math.max(floor, remaining - 90_000));
    }
  }
}

function rankedPass(base, atlas, maps, chunks, middle, bottom, width, depth, minLength, quota, count, stems = 0) {
  const order=longFirst().filter(it=>it.best.length>=minLength);
  const floor=Math.max(bottom,remaining-quota);
  const price=[1,9,117,1557,20781,277389][depth];
  if(!order.length || remaining-floor<price)return;
  const catalog=tailCatalog(maps,depth);
  const queues=[];
  for(const k of [0,1,3])for(const rev of [false,true])for(const item of order){
    if(remaining<=floor)return;
    const view=new Cube().apply(rotateMoves(rev?item.best:invert(item.best),orientations[k]));
    const result=stems ? rankLongEndpoints(view,2,width,stems,count,remaining-floor)
        : rankEndpoints(view,width,count,remaining-floor);
    remaining-=result.visits;
    queues.push({k,rev,item,codes:result.codes});
  }
  for(let j=0;j<count;j++)for(const q of queues){
    if(remaining<=floor)return;
    if(j>=q.codes.length || q.item.best.length<minLength)continue;
    const outer=word(q.codes[j]);
    tailJob(q.item,q.k,q.rev,outer,catalog,base,atlas,maps,chunks,middle,Math.max(floor,remaining-90000));
  }
}

// Opposite faces commute. Accumulate their quarter-turn powers inside each
// axis block. Removing an identity block exposes the preceding block again.
function reduceAxes(moves) {
  const blocks = [];
  for (const m of moves) {
    const face = Math.floor(m / 3), axis = face % 3, side = face < 3 ? 1 : 2;
    let block = blocks[blocks.length - 1];
    if (!block || block[0] !== axis) {
      block = [axis, 0, 0];
      blocks.push(block);
    }
    block[side] = (block[side] + m % 3 + 1) % 4;
    if (!block[1] && !block[2]) blocks.pop();
  }
  const result = [];
  for (const [axis, first, second] of blocks) {
    if (first) result.push(3 * axis + first - 1);
    if (second) result.push(3 * (axis + 3) + second - 1);
  }
  return result;
}

function axisPass(bottom, minLength) {
  for (const item of longFirst()) {
    if (item.best.length < minLength) continue;
    if (remaining - bottom < item.best.length) return;
    remaining -= item.best.length;
    const found = reduceAxes(item.best);
    if (found.length < item.best.length) accept(item, found);
  }
}

function finalSearch(base, atlas, maps, chunks, middle) {
  const bottom = Math.max(IMPROVEMENT_CAP - 885_150_000, remaining - 26_000_220);
  axisPass(bottom, 0);
  rankedPass(base, atlas, maps, chunks, middle, bottom, 4, 2, 17, 4_000_000, 2_048);
  orderedPass(base, atlas, maps, chunks, middle, bottom, 'four', 2, 18, 8_000_000, 'portfolio');
  orderedPass(base, atlas, maps, chunks, middle, bottom, 'triple', 3, 17, 5_000_000, 'portfolio');
  orderedPass(base, atlas, maps, chunks, middle, bottom, 'four', 2, 17, 3_000_000, 'portfolio');
  orderedPass(base, atlas, maps, chunks, middle, bottom, 'triple', 3, 17, 6_000_000, 'lexical');
}

// Search suffixes of a ranked prefix as a tree. A leaf whose full quotient
// is in the destination atlas can have a seven-turn crossing into the middle.
function treePass(cfg, base, atlas, maps, chunks, middle, floor) {
  const order = longFirst().filter(it => it.best.length >= cfg.min);
  if (!order.length) return;
  const jobs = [], ends = [], cp = new Uint8Array(8), ep = new Uint8Array(12);
  for (const frame of [0,1,3]) for (const rev of [false,true]) for (const it of order) {
    const origin = new Cube().apply(rotateMoves(rev ? it.best : invert(it.best), orientations[frame]));
    jobs.push({frame,rev,it,origin});
  }
  const sources = cfg.sources === 'root' ? [[]] : nextEnds[6].map(m=>[m]);
  const queues=[];
  for (const y of sources) for (const job of jobs) {
    if (remaining<=floor) return;
    const root = new Cube().apply(y).cornerMultiply(job.origin).edgeMultiply(job.origin);
    const ranked=rankEndpoints(root,cfg.stem,768,remaining-floor);
    remaining-=ranked.visits;
    const codes=ranked.codes;
    queues.push({...job,root,y,codes,start:coordinates(root)});
  }
  function visit(q,a,b,c,path,last,depth) {
    if (remaining<=floor) return;
    remaining--;
    if (depth<cfg.branch) {
      for (const m of steps[last]) {
        if (remaining<=floor || q.it.best.length<cfg.min) return;
        const t=maps[m];
        visit(q,t.twist[a],t.flip[b],t.slice[c],19*path+m+1,Math.floor(m/3),depth+1);
      }
      return;
    }
    const key=qkey(a,b,c);
    if (!atlas.has(key)) return;
    getEnds(key,base,maps,ends,floor);
    if (!ends.length) return;
    const lo=path%radix, mi=Math.floor(path/radix)%radix, hi=Math.floor(path/(radix*radix));
    for (let i=0; i<8; i++) targetCorners[i]=q.root.cp[chunks.fc[8*hi+chunks.fc[8*mi+chunks.fc[8*lo+i]]]];
    for (let i=0; i<12; i++) targetEdges[i]=q.root.ep[chunks.fe[12*hi+chunks.fe[12*mi+chunks.fe[12*lo+i]]]];
    for (const w of ends) {
      if (remaining<=floor) return;
      remaining--;
      const w0=w%radix,w1=Math.floor(w/radix)%radix,w2=Math.floor(w/(radix*radix));
      const p=joinLookup(middle,cp,ep,0,0,0,w0,w1,w2,chunks,targetCorners,targetEdges);
      if (p===undefined) continue;
      const solution=reduceAxes(word(path).concat(invert(word(w)),invert(word(p)),q.y));
      if (solution.length>=q.it.best.length) continue;
      const mapped=rotateMoves(solution,undo[q.frame]);
      accept(q.it,q.rev?invert(mapped):mapped);
    }
  }
  for (let rank=0; rank<768; rank++) for (const q of queues) {
    if (remaining<=floor) return;
    if (q.it.best.length<cfg.min || rank>=q.codes.length) continue;
    const path=q.codes[rank], outside=word(path);
    let [a,b,c]=q.start;
    for (const m of outside) {const t=maps[m]; a=t.twist[a];b=t.flip[b];c=t.slice[c];}
    visit(q,a,b,c,path,Math.floor(outside[outside.length-1]/3),0);
  }
}

// Vertices are cube states along the current solution. A subgroup word P
// and a destination word W give an exact shortcut P W between two vertices.
function chordPass(base, atlas, maps, chunks, middle, floor) {
  const ends = [], cp = new Uint8Array(8), ep = new Uint8Array(12);
  for (const item of longFirst()) {
    if (remaining <= floor) return;
    const stop = Math.max(floor, remaining - 160_000);
    const nodes = [], arcs = [], ids = new Map();
    function vertex(prefix, cube) {
      const state = cube.toFacelets();
      if (ids.has(state)) return ids.get(state);
      const id = nodes.length;
      ids.set(state, id);
      nodes.push(prefix.slice());
      arcs.push(new Map());
      return id;
    }
    function edge(a, b, moves) {
      const current = arcs[a].get(b);
      if (current && current.length <= moves.length) return;
      arcs[a].set(b, moves);
      arcs[b].set(a, invert(moves));
    }
    const cube = new Cube(), prefix = [];
    let end = vertex(prefix, cube);
    for (const m of item.best) {
      if (remaining <= stop) return;
      remaining--;
      prefix.push(m);
      cube.turn(m);
      const next = vertex(prefix, cube);
      edge(end, next, [m]);
      end = next;
    }
    function distancesFrom(start) {
      const dist = nodes.map(() => Infinity), queue = [start];
      dist[start] = 0;
      for (let i = 0; i < queue.length; i++) {
        const u = queue[i];
        for (const v of arcs[u].keys()) if (dist[v] === Infinity) {
          dist[v] = dist[u] + 1;
          queue.push(v);
        }
      }
      return dist;
    }
    const fromStart = distancesFrom(0), toEnd = distancesFrom(end), pairs = [];
    for (let a = 0; a < nodes.length; a++) for (let b = 0; b < nodes.length; b++) {
      const allowance = item.best.length - 1 - fromStart[a] - toEnd[b];
      if (a !== b && allowance >= 3 && !arcs[a].has(b)) pairs.push({a, b, allowance});
    }
    pairs.sort((x, y) => y.allowance - x.allowance);
    const views = [0, 1, 3].map(frame => ({
      frame, states: nodes.map(w => {
        const seq = rotateMoves(w, orientations[frame]);
        return {forward:new Cube().apply(seq), back:new Cube().apply(invert(seq))};
      })
    }));
    search: for (const {a, b} of pairs) for (const {frame, states} of views) {
      for (const reverse of [false, true]) {
        if (remaining <= stop) break search;
        if (arcs[a].get(b)?.length <= 1) continue;
        remaining--;
        const x = reverse ? b : a, y = reverse ? a : b;
        const next = states[y].forward;
        const product = states[x].back.clone().cornerMultiply(next).edgeMultiply(next);
        const key = qkey(...coordinates(product));
        if (!atlas.has(key)) continue;
        ends.length = 0;
        if (key === qkey(0, 0, rankMask[3840])) ends.push(0);
        else getEnds(key, base, maps, ends, Math.max(stop, remaining - 240));
        if (ends.length > 24) {
          ends.sort((u, v) => u - v);
          ends.length = 24;
        }
        for (const w of ends) {
          if (remaining <= stop) break search;
          remaining--;
          const lo = w % radix, mi = Math.floor(w/radix) % radix, hi = Math.floor(w/(radix*radix));
          const p=joinLookup(middle,cp,ep,0,0,0,lo,mi,hi,chunks,product.cp,product.ep);
          if (p !== undefined) edge(x, y, rotateMoves(reduceAxes(word(p).concat(word(w))), undo[frame]));
        }
      }
    }
    const dist = nodes.map(() => Infinity), seen = nodes.map(() => false), previous = [];
    dist[0] = 0;
    for (;;) {
      let u = -1;
      for (let v = 0; v < nodes.length; v++)
        if (!seen[v] && (u < 0 || dist[v] < dist[u])) u = v;
      if (u < 0 || u === end) break;
      seen[u] = true;
      for (const [v, moves] of arcs[u]) if (dist[u] + moves.length < dist[v]) {
        dist[v] = dist[u] + moves.length;
        previous[v] = {u, moves};
      }
    }
    const parts = [];
    for (let v = end; v !== 0; v = previous[v].u) parts.push(previous[v].moves);
    const result = reduceAxes(parts.reverse().flat());
    if (result.length < item.best.length) accept(item, result);
  }
}

function extendSearch(base, atlas, maps, chunks, middle) {
  const bottom = Math.max(IMPROVEMENT_CAP - 893_250_000, remaining - 9_000_000);
  chordPass(base, atlas, maps, chunks, middle, Math.max(bottom,remaining-750_000));
  treePass({min:18,stem:3,branch:2,sources:"root"}, base, atlas, maps, chunks, middle, Math.max(bottom,remaining-5_250_000));
  treePass({min:18,stem:3,branch:3,sources:"one"}, base, atlas, maps, chunks, middle, Math.max(bottom,remaining-2_250_000));
  rankedPass(base, atlas, maps, chunks, middle, bottom, 5, 2, 19, 1_750_000, 1_024, 20);
  treePass({min:17,stem:2,branch:2,sources:"one"}, base, atlas, maps, chunks, middle, Math.max(bottom,remaining-5_000_000));
}

function appendedViews(cfg,floor) {
  const order=longFirst().filter(it=>it.best.length>=cfg.min);
  for(const frame of cfg.frames)for(const rev of [false,true])for(const it of order){
    if(remaining<=floor)return;
    if(it.best.length<cfg.min)continue;
    const root=new Cube().apply(rotateMoves(rev?it.best:invert(it.best),orientations[frame]));
    const result=searchEndpoint(root,it.best.length-1,Math.min(cfg.job,remaining-floor),cfg);
    remaining-=result.visits;
    if(result.moves){
      const w=rotateMoves(result.moves,undo[frame]);
      accept(it,rev?invert(w):w);
    }
  }
}

// Append a short free ending Z to an interval product R. Match R Z = H W
// in the resident atlas; the resulting bridge for R is H W Z^-1.
function crossingPass(cfg,base,atlas,maps,chunks,middle,floor) {
  const ends=[], cp=new Uint8Array(8),ep=new Uint8Array(12),path=[];
  const windows=[];
  for(const item of longFirst()){
    const seq=item.best;
    for(let len=cfg.low;len<=Math.min(cfg.high,seq.length);len++)for(let i=0;i+len<=seq.length;i++){
      windows.push({item,seq,i,len,priority:Math.abs(len-cfg.center)});
    }
  }
  windows.sort((a,b)=>a.priority-b.priority);
  for(const {item,seq,i,len} of windows)for(const frame of cfg.frames)for(const rev of [false,true]){
    if(remaining<=floor)return;
    const raw=seq.slice(i,i+len);
    const root=new Cube().apply(rotateMoves(rev?invert(raw):raw,orientations[frame]));
    const stop=Math.max(floor,remaining-cfg.job);
    function walk(t,f,s,last) {
      if(remaining<=stop)return;
      remaining--;
      if(path.length<cfg.depth){
        for(const m of steps[last]){
          if(remaining<=stop)return;
          path.push(m);
          walk(maps[m].twist[t],maps[m].flip[f],maps[m].slice[s],Math.floor(m/3));
          path.pop();
        }
        return;
      }
      const key=qkey(t,f,s);
      if(!atlas.has(key))return;
      ends.length=0;
      if(key===qkey(0,0,rankMask[3840]))ends.push(0);
      else getEnds(key,base,maps,ends,Math.max(stop,remaining-cfg.fetch));
      if(!ends.length)return;
      ends.sort((a,b)=>a-b);
      const prod=root.clone().apply(path);
      for(let j=0;j<Math.min(ends.length,cfg.keep);j++){
        if(remaining<=stop)return;
        remaining--;
        const w=ends[j],lo=w%radix,mi=Math.floor(w/radix)%radix,hi=Math.floor(w/(radix*radix));
        composePart(cp,8,0,0,0,lo,mi,hi,chunks.fc,chunks.ic,prod.cp);
        composePart(ep,12,0,0,0,lo,mi,hi,chunks.fe,chunks.ie,prod.ep);
        const p=middle.get(subgroupKey(cp,ep));
        if(p===undefined)continue;
        const bridge=rotateMoves(reduceAxes(word(p).concat(word(w),invert(path))),undo[frame]);
        const result=reduceAxes(seq.slice(0,i).concat(rev?invert(bridge):bridge,seq.slice(i+len)));
        if(result.length<item.best.length)accept(item,result);
      }
    }
    walk(...coordinates(root),6);
  }
}

function appendedSearch(base,atlas,maps,chunks,middle) {
  const bottom=Math.max(IMPROVEMENT_CAP - 897_500_000, remaining - 4_250_000);
  appendedViews({"min":19,"start":10,"leaf":192,"offset":7,"rank":0,"frames":[0,1,3,2,4,5],"job":230000}, Math.max(bottom, remaining - 1_500_000));
  crossingPass({"depth":3,"center":16,"low":6,"high":20,"job":14000,"fetch":110,"keep":16,"frames":[2,4,5]},base,atlas,maps,chunks,middle,Math.max(bottom, remaining - 2_750_000));
}

// A joint twist/flip/slice lookup rejects a subtree whose residual cannot
// reach the phase-two subgroup within the remaining phase-one depth.
function refineEndpoints(cfg, base, atlas, floor) {
  const order = longFirst().filter(item => item.best.length >= cfg.min);
  if (!order.length || remaining-floor < 495) return;
  // Charge coordinate translation per active pass, including reuse.
  remaining -= 495;
  const slices = phaseSliceRanks(rankMask);
  function allows(twist, flip, index, depth) {
    const slice = slices[index], tf = 2048*twist+flip, key = tf*495+slice;
    if (depth === 7) return atlas.has(key);
    if (!(base.occupied[tf&131071] & (1<<(slice&31)))) return false;
    return base.head[base.slot(key)] !== 0;
  }
  for (const frame of cfg.frames) for (const reverse of cfg.directions) for (const item of order) {
    if (remaining <= floor) return;
    if (item.best.length < cfg.min) continue;
    const root = new Cube().apply(rotateMoves(reverse ? item.best : invert(item.best), orientations[frame]));
    const r = atlasEndpoint(root, item.best.length-1, Math.min(cfg.job,remaining-floor), cfg, allows);
    remaining -= r.visits;
    if (r.moves) {
      const local = rotateMoves(r.moves, undo[frame]);
      accept(item, reverse ? invert(local) : local);
    }
  }
}

function finalRefinement(base, atlas) {
  const floor = Math.max(IMPROVEMENT_CAP - 898_400_990, remaining - 900_990);
  refineEndpoints({"min":18,"start":12,"offset":11,"rank":1,"leaf":256,"frames":[4],"directions":[false],"gate":6,"job":45000}, base, atlas, Math.max(floor, remaining - 450_495));
  refineEndpoints({"min":18,"start":13,"offset":14,"rank":0,"leaf":128,"frames":[3],"directions":[true],"gate":6,"job":45000}, base, atlas, Math.max(floor, remaining - 450_495));
}

// Rank whole-cube views by their two phase-one bounds. At a tie the first
// frame/direction in the fixed portfolio owns the single endpoint search.
function rankedHardEndpoint(cfg, base, atlas, floor) {
  const order = longFirst();
  if (!order.length || order[0].best.length < cfg.min || remaining-floor < 495) return;
  remaining -= 495;
  const slices = phaseSliceRanks(rankMask);
  function reachable(twist, flip, index, depth) {
    const slice = slices[index], tf = 2048*twist+flip, key = tf*495+slice;
    if (depth === 7) return atlas.has(key);
    return Boolean(base.occupied[tf&131071] & (1<<(slice&31))) && base.head[base.slot(key)] !== 0;
  }
  for (const item of order) {
    if (item.best.length < cfg.min) continue;
    let best = null;
    for (const frame of cfg.frames) for (const reverse of cfg.directions) {
      if (remaining <= floor) return;
      remaining--;
      const root = new Cube().apply(rotateMoves(reverse ? item.best : invert(item.best),orientations[frame]));
      const priority = bridgePriority(root);
      if (!best || priority > best.priority) best = {root,frame,reverse,priority};
    }
    if (remaining <= floor) return;
    const r = atlasEndpoint(best.root,item.best.length-1,Math.min(cfg.job,remaining-floor),cfg,reachable);
    remaining -= r.visits;
    if (r.moves) {
      const moves = rotateMoves(r.moves,undo[best.frame]);
      accept(item,best.reverse ? invert(moves) : moves);
    }
  }
}

function finalEndpoint(base, atlas) {
  const floor = Math.max(IMPROVEMENT_CAP - 899_351_605, remaining - 950_615);
  rankedHardEndpoint({"min":19,"frames":[7,8,13,14,16,20],"directions":[true,false],"job":95000,"start":12,"offset":5,"leaf":256,"rank":0,"gate":6}, base, atlas, floor);
}

// Search one longest incumbent. The final two outside turns act on opposite
// faces, so their canonical order puts the lower-numbered face first.
function oppositePairBank(base, atlas, maps, chunks, middle, floor) {
  const item = longFirst()[0];
  if (item.best.length < 19 || remaining-floor < 117) return;
  const catalog = tailCatalog(maps, 2);
  for (let first=0; first<18; first++) {
    const firstFace = Math.floor(first/3), axis = firstFace%3;
    for (let second=0; second<18; second++) {
      if (!legal(firstFace, second) || !legal(Math.floor(second/3), 3*axis)) continue;
      for (let thirdPower=0; thirdPower<3; thirdPower++) {
        for (let fourthPower=0; fourthPower<3; fourthPower++) {
          if ((thirdPower===1) === (fourthPower===1)) continue;
          if (remaining <= floor) return;
          remaining--;
          const outer = [first, second, 3*axis+thirdPower, 3*(axis+3)+fourthPower];
          for (const frame of [0,1,3]) {
            if (remaining <= floor || item.best.length < 19) return;
            tailJob(item,frame,false,outer,catalog,base,atlas,maps,chunks,middle,floor);
          }
          if (item.best.length < 19) return;
        }
      }
    }
  }
}

function v24Search(base, atlas, maps, chunks, middle) {
  const floor = Math.max(IMPROVEMENT_CAP - 899_417_141, remaining - 65_536);
  oppositePairBank(base, atlas, maps, chunks, middle, Math.max(floor, remaining - 65_536));
}

// Six-turn sources with quarter turns around a pair of adjacent half turns.
// The fixed exterior is the first inverse side quarter turn in the bank.
function adjacentHalfTurns(base, atlas, maps, chunks, middle, floor) {
  const item = longFirst()[0];
  if (!item || item.best.length < 19 || remaining <= floor) return;
  const outside = 5;
  const view = item.cube.clone().turn(outside), transform = quotientMaps(view);
  const ends = [], cp = new Uint8Array(8), ep = new Uint8Array(12);
  const quarters = [0, 2], half = [1];
  function walk(depth, last, twist, flip, slice, source) {
    if (remaining <= floor) return false;
    remaining--;
    if (depth < 6) {
      const powers = depth === 3 || depth === 4 ? half : quarters;
      for (let face = 0; face < 6; face++) {
        if (depth === 0 ? face % 3 === 0 : face === last || face === last - 3) continue;
        for (const power of powers) {
          if (remaining <= floor) return false;
          const move = 3 * face + power, next = maps[move];
          if (walk(depth + 1, face, next.twist[twist], next.flip[flip], next.slice[slice], 19 * source + move + 1)) return true;
        }
      }
      return false;
    }
    const key = qkey(transform.twist[twist], transform.flip[flip], transform.slice[slice]);
    if (!atlas.has(key)) return false;
    getEnds(key, base, maps, ends, floor);
    const y0 = source % radix, y1 = Math.floor(source / radix);
    for (const w of ends) {
      if (remaining <= floor) break;
      remaining--;
      const p = joinLookup(middle, cp, ep, y0, y1, 0, w % radix, Math.floor(w / radix) % radix,
        Math.floor(w / (radix * radix)), chunks, view.cp, view.ep);
      if (p === undefined) continue;
      const moves = reduceAxes([outside, ...invert(word(w)), ...invert(word(p)), ...word(source)]);
      if (accept(item, moves)) return true;
    }
    return false;
  }
  walk(0, 6, 0, 0, rankMask[3840], 0);
}

function v25Search(base, atlas, maps, chunks, middle) {
  const floor = Math.max(IMPROVEMENT_CAP - 899_482_677, remaining - 65_536);
  adjacentHalfTurns(base, atlas, maps, chunks, middle, floor);
}

// Each pass enumerates an exact six- or seven-turn source, then joins the
// resident destination atlas and exact subgroup table. A shape describes
// relationships among face axes and powers independently of the input.
function boundedSourcePass(spec, base, atlas, maps, chunks, middle, floor) {
  const order = longFirst(), longest = order[0].best.length;
  if (longest < 18 || remaining <= floor) return;
  const kind = spec.kind, cycle = kind === 'cycle', alternating = kind === 'two-axis';
  const depthLimit = cycle ? 6 : 7;
  const path = new Uint8Array(depthLimit), axes = new Uint8Array(depthLimit);
  const powers = kind === 'echo' ? [2, 1, 0] : [0, 1, 2];
  const ends = [], cp = new Uint8Array(8), ep = new Uint8Array(12);

  function faceAllowed(depth, face, runs, doubled) {
    if (!depth) return face % 3 !== 0;
    const last = Math.floor(path[depth-1]/3), axis = face % 3, first = axes[0];
    if (face === last || face === last - 3) return false;
    if (cycle) {
      if (axis === last % 3) return !doubled && runs > 1 && runs < 5;
      if (runs >= 5 || (runs === 2 && axis === first)) return false;
      return runs < 3 || axis === axes[runs-3];
    }
    if (kind === 'pairs') {
      if (depth === 1 || depth === 5) return face === (last+3)%6;
      return depth !== 6 || axis === first;
    }
    if (kind === 'echo') return depth % 2 ? axis !== first : axis === first;
    if (depth >= 4) {
      const previous = Math.floor(path[6-depth]/3);
      return face === (previous % 3 === first ? (previous+3)%6 : previous);
    }
    if (depth === 1) return axis !== first;
    if (alternating) return axis === axes[depth%2];
    return depth === 2 ? axis !== first && axis !== axes[1] : axis === first;
  }

  function powerAllowed(depth, move, halves, sameAxis) {
    const half = move % 3 === 1;
    if (!depth && half) return false;
    if (cycle) {
      if (sameAxis && half === (path[depth-1]%3 === 1)) return false;
      const count = halves + Number(half);
      return count <= 2 && (depth < 5 || count === 2);
    }
    if (kind === 'pairs') return half === (depth === 4 || depth === 5);
    if (kind === 'echo') {
      if (half !== (depth === 3)) return false;
      if (depth < 4 || depth % 2) return true;
      // Three of the four turns about the anchor axis must be identical.
      let maxCount = 0;
      for (let s = 0; s <= depth; s += 2) {
        const test = s === depth ? move : path[s];
        let count = Number(move === test);
        for (let t = 0; t < depth; t += 2) count += Number(path[t] === test);
        maxCount = Math.max(maxCount,count);
      }
      return maxCount + (6-depth)/2 >= 3;
    }
    if (!alternating) return !half;
    if (half && (halves === 2 || (halves === 1 && path[depth-1]%3 !== 1))) return false;
    return depth < 6 || halves + Number(half) === 2;
  }

  for (const item of order.slice(0, spec.items)) {
    if (item.best.length !== longest || remaining <= floor) break;
    const side = spec.reverse ? item.best : invert(item.best);
    const view = new Cube().apply(rotateMoves(side, orientations[spec.frame]));
    const transform = quotientMaps(view), stop = Math.max(floor, remaining-spec.job);
    function visit(depth, twist, flip, slice, code, halves, runs, doubled) {
      if (remaining <= stop) return false;
      remaining--;
      if (depth < depthLimit) {
        for (let i = 0; i < 6; i++) {
          const face = spec.high ? 5-i : i;
          if (!faceAllowed(depth,face,runs,doubled)) continue;
          const axis = face % 3, same = depth > 0 && Math.floor(path[depth-1]/3)%3 === axis;
          const nextRuns = runs + Number(!same);
          axes[cycle ? nextRuns-1 : depth] = axis;
          for (const power of powers) {
            if (remaining <= stop) return false;
            const move = 3*face + power;
            if (!powerAllowed(depth,move,halves,same)) continue;
            path[depth] = move;
            const next = maps[move];
            if (visit(depth+1,next.twist[twist],next.flip[flip],next.slice[slice],
                19*code+move+1,halves+Number(power===1),nextRuns,doubled||same)) return true;
          }
        }
        return false;
      }
      const key = qkey(transform.twist[twist],transform.flip[flip],transform.slice[slice]);
      if (!atlas.has(key)) return false;
      getEnds(key,base,maps,ends,stop);
      for (const end of ends) {
        if (remaining <= stop) return false;
        remaining--;
        const mid = joinLookup(middle,cp,ep,code%radix,Math.floor(code/radix)%radix,
          Math.floor(code/(radix*radix)),end%radix,Math.floor(end/radix)%radix,
          Math.floor(end/(radix*radix)),chunks,view.cp,view.ep);
        if (mid === undefined) continue;
        const local = reduceAxes(invert(word(end)).concat(invert(word(mid)),word(code)));
        if (local.length >= longest) continue;
        const answer = rotateMoves(local,undo[spec.frame]);
        if (accept(item,spec.reverse ? invert(answer) : answer)) return true;
      }
      return false;
    }
    if (visit(0,0,0,rankMask[3840],0,0,0,false)) return;
  }
}

function v26Search(base, atlas, maps, chunks, middle) {
  const floor = IMPROVEMENT_CAP - 899_524_149;
  boundedSourcePass({"kind":"three-axis","high":false,"reverse":true,"frame":0,"job":128,"items":4}, base, atlas, maps, chunks, middle, Math.max(floor, remaining - 512));
  boundedSourcePass({"kind":"two-axis","high":true,"reverse":false,"frame":1,"job":16384,"items":1}, base, atlas, maps, chunks, middle, Math.max(floor, remaining - 16_384));
  boundedSourcePass({"kind":"cycle","high":false,"reverse":false,"frame":3,"job":4096,"items":1}, base, atlas, maps, chunks, middle, Math.max(floor, remaining - 4_096));
  boundedSourcePass({"kind":"pairs","high":true,"reverse":false,"frame":3,"job":1024,"items":2}, base, atlas, maps, chunks, middle, Math.max(floor, remaining - 2_048));
  boundedSourcePass({"kind":"pairs","high":false,"reverse":false,"frame":3,"job":1024,"items":2}, base, atlas, maps, chunks, middle, Math.max(floor, remaining - 2_048));
  boundedSourcePass({"kind":"echo","high":false,"reverse":true,"frame":0,"job":4096,"items":4}, base, atlas, maps, chunks, middle, Math.max(floor, remaining - 16_384));
}

// Independent outer turns extend the resident seven-turn destination catalog.
function extendSource(spec, base, atlas, maps, chunks, middle, floor) {
  const order = longFirst(), longest = order[0].best.length;
  if (longest < spec.min || remaining <= floor) return;
  const path = [], ends = [], corners = new Uint8Array(8), edges = new Uint8Array(12);
  const allowed = (depth,move) => {
    const face = Math.floor(move/3), axis = face%3;
    if (!depth) return axis !== 0 && move%3 !== 1;
    const last = Math.floor(path[depth-1]/3);
    if (face === last || face === last-3) return false;
    const first = Math.floor(path[0]/3)%3;
    if (spec.kind === 'tandem') {
      if ((move%3 === 1) !== (depth === 5)) return false;
      if (depth === 1) return axis !== first;
      if (depth === 2) return face === (Math.floor(path[1]/3)+3)%6;
      if (depth === 5) return face === (Math.floor(path[0]/3)+3)%6;
      return move === path[depth===6 ? 2 : depth-3];
    }
    if (spec.kind === 'mirror') {
      if (move%3 === 1) return false;
      if (depth === 1) return axis !== first;
      const second = Math.floor(path[1]/3)%3;
      if (depth === 2) return axis !== first && axis !== second;
      if (depth === 3) return axis === first;
      const other = Math.floor(path[6-depth]/3);
      return face === (other%3 === first ? (other+3)%6 : other);
    }
    // The outer move recurs. An inner turn is undone across the half-turn center.
    if (spec.kind === 'bracket' || spec.kind === 'opposed') {
      const cross=spec.kind === 'opposed';
      if ((move%3 === 1) !== (depth === 3 || (cross && depth === 5))) return false;
      if (depth===1) return axis !== first;
      if (depth===2) return face === (Math.floor(path[0]/3)+3)%6;
      if (depth===3) return axis !== first && axis !== Math.floor(path[1]/3)%3;
      if (depth===4) {
        const anchor=path[cross ? 1 : 2];
        return move === 3*Math.floor(anchor/3)+2-anchor%3;
      }
      if (depth===5) return face === (Math.floor(path[cross ? 1 : 3]/3)+3)%6;
      return move === path[0];
    }
    if (depth<4) {
      if (path.includes(move)) return false;
      if (depth===1) return axis!==first && move%3!==1;
      if (depth===2) return axis===first && face!==Math.floor(path[0]/3) && move%3!==1;
      return axis!==first && axis!==Math.floor(path[1]/3)%3 && move%3===1;
    }
    // Three different opening turns recur in the closing three slots.
    const at=path.indexOf(move);
    return at>=0 && at<4 && path.lastIndexOf(move)===at;
  };
  const vertical = [0,2,9,11], lateral = [3,5,6,8,12,14,15,17];
  const exteriors = {leading:[[0]], side:[[3]], single:vertical.map(m => [m]), none:[[]]};
  const groups = spec.shell === 'double'
    ? vertical.flatMap(a => lateral.map(b => [a,b])) : exteriors[spec.shell];
  const moves = Array.from({length:18}, (_, i) =>
    spec.order ? 3*Math.floor(i/3) + [2,0,1][i%3] : i);
  const oddMoves = spec.order === 'alternating'
    ? moves.map(m => 3*(5-Math.floor(m/3)) + m%3) : moves;
  const eligible = order.filter(it => it.best.length === (spec.max ?? longest));
  if (spec.last) eligible.reverse();
  for (const item of eligible.slice(0,spec.items)) {
    const side = spec.reverse ? item.best : invert(item.best);
    const root = new Cube().apply(rotateMoves(side,orientations[spec.frame]));
    for (const outer of groups) {
      if (remaining <= floor) return;
      remaining -= 1;
      let view = root;
      if (outer.length) {
        view = spec.left ? new Cube().apply(outer).cornerMultiply(root).edgeMultiply(root) : root.clone().apply(outer);
      }
      const transform = quotientMaps(view), stop = Math.max(floor,remaining-spec.job);
      function walk(t,f,s,code) {
        if (remaining<=stop) return false;
        remaining--;
        if (path.length<7) {
          for (const m of (path.length%2 ? oddMoves : moves)) {
            if (remaining<=stop) break;
            if (!allowed(path.length,m)) continue;
            path.push(m);
            const next=maps[m], found=walk(next.twist[t],next.flip[f],next.slice[s],19*code+m+1);
            path.pop();
            if (found) return true;
          }
          return false;
        }
        const k=qkey(transform.twist[t],transform.flip[f],transform.slice[s]);
        if (!atlas.has(k)) return false;
        getEnds(k,base,maps,ends,stop);
        for (const end of ends) {
          if (remaining<=stop) break;
          remaining--;
          const mid=joinLookup(middle,corners,edges,code%radix,Math.floor(code/radix)%radix,Math.floor(code/(radix*radix)),
            end%radix,Math.floor(end/radix)%radix,Math.floor(end/(radix*radix)),chunks,view.cp,view.ep);
          if (mid===undefined) continue;
          let route=invert(word(end)).concat(invert(word(mid)),word(code));
          route = spec.left ? route.concat(outer) : outer.concat(route);
          route=rotateMoves(reduceAxes(route),undo[spec.frame]);
          if (accept(item,spec.reverse ? invert(route) : route)) return true;
        }
        return false;
      }
      if (walk(0,0,rankMask[3840],0)) return;
    }
  }
}

function v27Search(base, atlas, maps, chunks, middle) {
  const floor = IMPROVEMENT_CAP - 899_533_408;
  extendSource({"kind":"mirror","reverse":true,"frame":0,"job":128,"items":1,"min":19,"shell":"double","left":true}, base, atlas, maps, chunks, middle, Math.max(floor, remaining - 4_128));
  extendSource({"kind":"mirror","reverse":true,"frame":0,"job":128,"items":2,"min":18,"shell":"leading","left":true}, base, atlas, maps, chunks, middle, Math.max(floor, remaining - 258));
  extendSource({"kind":"returns","reverse":false,"frame":3,"job":256,"items":2,"min":18,"shell":"leading","left":false,"order":"alternating"}, base, atlas, maps, chunks, middle, Math.max(floor, remaining - 514));
  extendSource({"kind":"bracket","reverse":false,"frame":3,"job":1024,"items":1,"min":18,"shell":"side","left":false,"order":"inverse","last":true}, base, atlas, maps, chunks, middle, Math.max(floor, remaining - 1_025));
  extendSource({"kind":"tandem","reverse":true,"frame":0,"job":512,"items":1,"min":18,"shell":"single","left":true,"order":"alternating","last":true}, base, atlas, maps, chunks, middle, Math.max(floor, remaining - 2_052));
  extendSource({"kind":"returns","reverse":false,"frame":3,"job":256,"items":1,"min":17,"max":17,"shell":"none","left":false,"order":"alternating"}, base, atlas, maps, chunks, middle, Math.max(floor, remaining - 257));
  extendSource({"kind":"opposed","reverse":false,"frame":1,"job":1024,"items":1,"min":17,"max":17,"shell":"none","left":false,"order":"inverse"}, base, atlas, maps, chunks, middle, Math.max(floor, remaining - 1_025));
}

// Append a shifted destination to a short source with repeated face or axis structure.
function shiftedJoin(spec, base, atlas, maps, chunks, middle, floor) {
  const ordered = longFirst();
  if (spec.maxDraw && ordered[0].best.length>spec.maxDraw) return;
  const eligible = ordered.filter(it => it.best.length === spec.length);
  if (spec.last) eligible.reverse();
  const corners = new Uint8Array(8), edges = new Uint8Array(12), ends = [], path = [];
  const turns = Array.from({length:18}, (_,i) => spec.desc ? 17-i : i);
  // Relative face relations leave the actual faces and turn directions free.
  function permits(depth, m) {
    const face = Math.floor(m/3), half = m%3 === 1;
    if (!depth) return face%3 !== 0 && !half;
    if (!legal(Math.floor(path[depth-1]/3),m)) return false;
    const first = Math.floor(path[0]/3);
    if (spec.shape === 'twoAxes') {
      if (depth === 2 && face !== first) return false;
      if ((depth === 1 || depth === 4) && face%3 === first%3) return false;
      if (half || (face%3 !== 0 && face%3 !== first%3)) return false;
      return depth !== 5 || face === first;
    }
    if (spec.shape === 'circuit') {
      const second=depth>1 ? Math.floor(path[1]/3) : -1;
      if (half !== (depth === 3 || depth === 6)) return false;
      if (depth === 1) return face%3 !== first%3;
      if (depth === 2) return face === (first+3)%6;
      if (depth === 3) return face%3 !== first%3 && face%3 !== second%3;
      if (depth === 4) return face === (second+3)%6;
      return face%3 === (depth === 5 ? first : second)%3;
    }
    if (spec.shape === 'pair') {
      if (depth === 1) return face === (first+3)%6 && !half;
      if (depth === 4) return face%3 === first%3 && half;
      return !half && face%3 !== first%3;
    }
    if (spec.shape === 'return') {
      if (depth === 3) return m === path[1];
      return half === (depth >= 4);
    }
    if (depth === 4) return (face === (first+3)%6 && !half && Math.floor(path[3]/3)===first) || (face===first && half && Math.floor(path[3]/3)!==first);
    if (depth === 3) return (face===first && half) || (face===(first+3)%6 && !half);
    return true;
  }
  const exteriors = [];
  for (const first of turns) {
    if (first%3 === 1 || Math.floor(first/3)%3 === 0) continue;
    if (spec.power !== undefined && first%3 !== spec.power) continue;
    if (spec.shell === 'single') exteriors.push([first]);
    else for (const second of turns) {
      if (Math.floor(second/3)%3 !== 0 || (second%3 === 1) !== (spec.shell === 'half')) continue;
      exteriors.push([first,second]);
    }
  }
  const depthLimit = {pair:5, return:6, bookend:5, twoAxes:6, circuit:7}[spec.shape];
  for (const item of eligible.slice(0,spec.items)) {
    const view = new Cube().apply(rotateMoves(spec.reverse ? item.best : invert(item.best),orientations[spec.frame]));
    const roots = new Array(exteriors.length), coordinates = quotientMaps(view);
    for (let j=0;j<exteriors.length;j++) {
      if (remaining <= floor) return;
      remaining--; // exterior setup
      const outer = exteriors[j], shifted = view.clone().apply(outer);
      roots[j] = shifted;
    }
    const stop = Math.max(floor,remaining-spec.job);
    function walk(t,f,s,code) {
      if (remaining <= stop) return false;
      remaining--; // source prefix
      if (path.length < depthLimit) {
        for (const m of turns) {
          if (remaining <= stop) break;
          if (!permits(path.length,m)) continue;
          path.push(m);
          const next=maps[m], hit=walk(next.twist[t],next.flip[f],next.slice[s],19*code+m+1);
          path.pop();
          if (hit) return true;
        }
        return false;
      }
      const a=coordinates.twist[t], b=coordinates.flip[f], c=coordinates.slice[s];
      for (let j=0;j<roots.length;j++) {
        if (remaining <= stop) break;
        remaining--; // shifted key
        const outer=exteriors[j], first=maps[outer[0]], cube=roots[j];
        let rt=first.twist[a], rf=first.flip[b], rs=first.slice[c];
        if (outer.length===2) {
          const second=maps[outer[1]];
          rt=second.twist[rt]; rf=second.flip[rf]; rs=second.slice[rs];
        }
        const key=qkey(rt,rf,rs);
        if (!atlas.has(key)) continue;
        getEnds(key,base,maps,ends,stop);
        for (const end of ends) {
          if (remaining <= stop) break;
          remaining--; // middle lookup
          const mid=joinLookup(middle,corners,edges,code%radix,Math.floor(code/radix)%radix,Math.floor(code/(radix*radix)),
            end%radix,Math.floor(end/radix)%radix,Math.floor(end/(radix*radix)),chunks,cube.cp,cube.ep);
          if (mid === undefined) continue;
          const seq=reduceAxes(exteriors[j].concat(invert(word(end)),invert(word(mid)),word(code)));
          const route=rotateMoves(seq,undo[spec.frame]);
          if (accept(item,spec.reverse ? invert(route) : route)) return true;
        }
      }
      return false;
    }
    if (walk(0,0,rankMask[3840],0)) return;
  }
}

function v28Search(base, atlas, maps, chunks, middle) {
  const floor = IMPROVEMENT_CAP - 899_549_856;
  shiftedJoin({"shape":"return","length":17,"frame":0,"reverse":false,"desc":true,"shell":"single","items":3,"last":false,"job":2048,"power":0}, base, atlas, maps, chunks, middle, Math.max(floor, remaining - 6_156));
  shiftedJoin({"shape":"pair","length":18,"frame":0,"reverse":true,"desc":false,"shell":"half","items":1,"last":false,"job":1024,"power":0}, base, atlas, maps, chunks, middle, Math.max(floor, remaining - 1_032));
  shiftedJoin({"shape":"bookend","length":18,"frame":2,"reverse":false,"desc":false,"shell":"quarter","items":1,"last":false,"job":1024}, base, atlas, maps, chunks, middle, Math.max(floor, remaining - 1_056));
  shiftedJoin({"shape":"twoAxes","length":17,"frame":0,"reverse":false,"desc":false,"shell":"single","items":1,"last":true,"job":4096,"power":2}, base, atlas, maps, chunks, middle, Math.max(floor, remaining - 4_100));
  shiftedJoin({"shape":"circuit","length":17,"frame":1,"reverse":false,"desc":true,"shell":"single","items":2,"last":false,"job":2048,"power":2,"maxDraw":17}, base, atlas, maps, chunks, middle, Math.max(floor, remaining - 4_104));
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
    secondBank(base, atlas, maps, extendedChunks, sevenMiddle);
    finalSearch(base, atlas, maps, extendedChunks, sevenMiddle);
    extendSearch(base, atlas, maps, extendedChunks, sevenMiddle);
    appendedSearch(base, atlas, maps, extendedChunks, sevenMiddle);
    finalRefinement(base, atlas);
    finalEndpoint(base, atlas);
    v24Search(base, atlas, maps, extendedChunks, sevenMiddle);
    v25Search(base, atlas, maps, extendedChunks, sevenMiddle);
    v26Search(base, atlas, maps, extendedChunks, sevenMiddle);
    v27Search(base, atlas, maps, extendedChunks, sevenMiddle);
    v28Search(base, atlas, maps, extendedChunks, sevenMiddle);
  };
}
const finalCleanup = closingSearch();

const longest = longFirst()[0];
if (longest.best.length >= RESCUE_MIN_HTM) tryView(longest, 0, RESCUE_NODES);
finalCleanup?.();
remaining += reserved; // Also return unspent credit if closing was skipped.

console.error('improvementNodes', IMPROVEMENT_CAP - remaining);
} catch (error) { console.error(error); }
