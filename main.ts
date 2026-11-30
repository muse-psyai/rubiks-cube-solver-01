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
const IMPROVEMENT_CAP = 660_000_000;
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
const orientations = enumerateOrientations();
const undo = orientations.map(p => {
  const inverse = [];
  p.forEach((face, old) => { inverse[face] = old; });
  return inverse;
});
const sweepViews = Array.from({ length: 48 }, (_, v) => v).filter(v => !BASE_VIEWS.includes(v));
let remaining = IMPROVEMENT_CAP;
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
  const result = solve(view, { maxLength: ceiling, nodes: allowance, first: false });
  remaining -= result.nodes;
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
  const S = item.best;
  const sideCube = job.inverse ? new Cube().apply(S) : item.cube;
  const U = job.inverse ? invert(S) : S;
  const prefix = rotateMoves(job.moves, undo[job.k]);
  const T = sideCube.clone().apply(prefix);
  const Q = invert(prefix).concat(U);
  const Y = searchView(T, Q, 2 * job.k + 1, S.length - prefix.length - 1,
    allowance, floor);
  if (Y === null) return;
  const X = prefix.concat(Y);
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
floor = Math.max(0, remaining - 105_000_000);
for (const item of cases) {
  for (const v of sweepViews) {
    if (item.best.length <= 16 || remaining - floor < SWEEP_NODES) break;
    tryView(item, v, SWEEP_NODES, floor);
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
runPrefixes('t', triples, 19, 10_000, 76_000_000);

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
  const keys=new Uint32Array(size),head=new Uint32Array(size),link=new Uint32Array(tot+1);
  const code=new Uint32Array(tot+1),unique=new Uint32Array(tot),active=new Uint32Array(tot);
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
          if(!verified(item.cube,ans))throw Error('join replay');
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

runPrefixes('r', singles.slice(0, 16), 19, 750_000, 44_000_000);
runPrefixes('g', mixedTriples, 18, 5_000, 29_000_000, 2_500);
runPrefixes('h', mixedPairs, 19, 25_000, 24_000_000);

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
