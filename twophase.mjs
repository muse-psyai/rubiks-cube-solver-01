// make.fun's two-phase solver for rubiks-cube-solver-01: Herbert Kociemba's algorithm as cubejs 1.3.2 implements it
// (src/solve.coffee: its coordinates, move tables, pruning tables and move restrictions; MIT, "Copyright (c)
// 2013-2017 Petri Lehtinen <petri@digip.org>", "Copyright (c) 2018 Ludovic Fernandez"), ported to an ES module on
// typed arrays, with one change of driver: solve() keeps searching after its first solution for shorter ones, as
// Kociemba's own Cube Explorer does, until a node budget is spent. Deterministic: it counts nodes, never the clock.
//
//   initTables()                                     builds the tables once (about a second)
//   solve(cube, {maxLength, nodes, first})           {moves, nodes}: the shortest solution it found within maxLength
//                                                    moves and `nodes` search nodes; with `first`, the first one

import { BASIC, Cube } from './cube.mjs';

// ---------------------------------------------------------------- coordinates (cubejs's Include)

const Cnk = (n, k) => {
  if (n < k) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) {
    s *= i;
    s /= j;
  }
  return s;
};
const factorial = (n) => {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
};
const rotateLeft = (a, l, r) => {
  const t = a[l];
  for (let i = l; i < r; i++) a[i] = a[i + 1];
  a[r] = t;
};
const rotateRight = (a, l, r) => {
  const t = a[r];
  for (let i = r; i > l; i--) a[i] = a[i - 1];
  a[l] = t;
};

/** cubejs's permutationIndex: {get(cube), set(cube, index)} for the cubies start..end of the corners or the edges. */
function permutationIndex(corners, start, end, fromEnd = false) {
  const maxOur = end - start;
  const maxB = factorial(maxOur + 1);
  const maxAll = corners ? 7 : 11;
  const name = corners ? 'cp' : 'ep';
  const our = new Array(maxOur + 1).fill(0);
  return {
    set(cube, index) {
      for (let i = 0; i <= maxOur; i++) our[i] = i + start;
      let b = index % maxB;
      let a = (index / maxB) | 0;
      const perm = cube[name];
      for (let i = 0; i <= maxAll; i++) perm[i] = -1;
      for (let j = 1; j <= maxOur; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) {
          rotateRight(our, 0, j);
          k--;
        }
      }
      let x = maxOur;
      if (fromEnd) {
        for (let j = 0; j <= maxAll; j++) {
          const c = Cnk(maxAll - j, x + 1);
          if (a - c >= 0) {
            perm[j] = our[maxOur - x];
            a -= c;
            x--;
          }
        }
      } else {
        for (let j = maxAll; j >= 0; j--) {
          const c = Cnk(j, x + 1);
          if (a - c >= 0) {
            perm[j] = our[x];
            a -= c;
            x--;
          }
        }
      }
      return cube;
    },
    get(cube) {
      const perm = cube[name];
      for (let i = 0; i <= maxOur; i++) our[i] = -1;
      let a = 0;
      let b = 0;
      let x = 0;
      if (fromEnd) {
        for (let j = maxAll; j >= 0; j--) {
          if (start <= perm[j] && perm[j] <= end) {
            a += Cnk(maxAll - j, x + 1);
            our[maxOur - x] = perm[j];
            x++;
          }
        }
      } else {
        for (let j = 0; j <= maxAll; j++) {
          if (start <= perm[j] && perm[j] <= end) {
            a += Cnk(j, x + 1);
            our[x] = perm[j];
            x++;
          }
        }
      }
      for (let j = maxOur; j >= 0; j--) {
        let k = 0;
        while (our[j] !== start + j) {
          rotateLeft(our, 0, j);
          k++;
        }
        b = (j + 1) * b + k;
      }
      return a * maxB + b;
    },
  };
}

const COORD = {
  twist: {
    set(cube, twist) {
      let parity = 0;
      for (let i = 6; i >= 0; i--) {
        const ori = twist % 3;
        twist = (twist / 3) | 0;
        cube.co[i] = ori;
        parity += ori;
      }
      cube.co[7] = (3 - (parity % 3)) % 3;
      return cube;
    },
    get(cube) {
      let v = 0;
      for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i];
      return v;
    },
  },
  flip: {
    set(cube, flip) {
      let parity = 0;
      for (let i = 10; i >= 0; i--) {
        const ori = flip % 2;
        flip = (flip / 2) | 0;
        cube.eo[i] = ori;
        parity += ori;
      }
      cube.eo[11] = (2 - (parity % 2)) % 2;
      return cube;
    },
    get(cube) {
      let v = 0;
      for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i];
      return v;
    },
  },
  URFtoDLF: permutationIndex(true, 0, 5),
  URtoUL: permutationIndex(false, 0, 2),
  UBtoDF: permutationIndex(false, 3, 5),
  URtoDF: permutationIndex(false, 0, 5),
  FRtoBR: permutationIndex(false, 8, 11, true),
};

const cornerParity = (cube) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
};

// ---------------------------------------------------------------- tables (cubejs's moveTables and pruningTables)

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FRtoBR = 11880;
const N_SLICE1 = 495;
const N_SLICE2 = 24;
const N_URFtoDLF = 20160;
const N_URtoDF = 20160;
const N_URtoUL = 1320;
const N_UBtoDF = 1320;
const N_PARITY = 2;

const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

/** Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

/** The moves allowed after a move of face f (no face twice running, opposite faces only in the order U D, R L, F B). */
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) if (last === 6 || (face !== last && face !== last - 3)) for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  return Int8Array.from(out);
});
const NEXT2 = Array.from({ length: 7 }, (_, last) => Int8Array.from(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))));

// Alternate order for the post-v16 phase-one depth-12 pass.
const lateMoves = [14,9,8,3,17,0,13,10,7,4,16,1,12,11,6,5,15,2];
const lateNext = NEXT1.map(moves => Int8Array.from(lateMoves.filter(m => moves.includes(m))));

const moveBits = Int32Array.from({length: 18}, (_, m) => 1 << m);
const inverseBits = Int32Array.from({length: 18}, (_, m) => 1 << (m - m % 3 + 2 - m % 3));
const legalMasks = NEXT1.map(moves => moves.reduce((mask, m) => mask | moveBits[m], 0));
const moveRanks = NEXT1.map(moves => {
  const ranks = new Uint8Array(18);
  moves.forEach((m, i) => { ranks[m] = i; });
  return ranks;
});
const T = {};

function moveTable(corners, coord, size) {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  const apply = corners ? 'cornerMultiply' : 'edgeMultiply';
  for (let i = 0; i < size; i++) {
    COORD[coord].set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        cube[apply](BASIC[j]);
        table[i * 18 + j * 3 + k] = COORD[coord].get(cube);
      }
      cube[apply](BASIC[j]);
    }
  }
  return table;
}

function pruningTable(size, moves, next, directions) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      let upward = 0;
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) {
          table[j] = depth + 1;
          done++;
        }
        if (directions && table[j] === depth + 1) {
          upward |= moveBits[m];
          directions.down[j] |= inverseBits[m];
        }
      }
      if (directions) directions.up[i] = upward;
    }
  }
  return table;
}

/** Builds every table once. */
export function initTables() {
  if (T.ready) return;
  T.twist = moveTable(true, 'twist', N_TWIST);
  T.flip = moveTable(false, 'flip', N_FLIP);
  T.FRtoBR = moveTable(false, 'FRtoBR', N_FRtoBR);
  T.URFtoDLF = moveTable(true, 'URFtoDLF', N_URFtoDLF);
  T.URtoDF = moveTable(false, 'URtoDF', N_URtoDF);
  T.URtoUL = moveTable(false, 'URtoUL', N_URtoUL);
  T.UBtoDF = moveTable(false, 'UBtoDF', N_UBtoDF);
  T.merge = new Int32Array(336 * 336);
  const a = new Cube();
  const b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let v = 0;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) {
            v = -1;
            break;
          }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = v === -1 ? -1 : COORD.URtoDF.get(b);
    }
  }
  const all = Array.from({ length: 18 }, (_, m) => m);
  T.twistDirections = {down: new Uint32Array(N_SLICE1 * N_TWIST), up: new Uint32Array(N_SLICE1 * N_TWIST)};
  T.sliceTwist = pruningTable(N_SLICE1 * N_TWIST, all, (i, m) => {
    const slice = i % N_SLICE1;
    const twist = (i / N_SLICE1) | 0;
    return T.twist[twist * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  }, T.twistDirections);
  T.flipDirections = {down: new Uint32Array(N_SLICE1 * N_FLIP), up: new Uint32Array(N_SLICE1 * N_FLIP)};
  T.sliceFlip = pruningTable(N_SLICE1 * N_FLIP, all, (i, m) => {
    const slice = i % N_SLICE1;
    const flip = (i / N_SLICE1) | 0;
    return T.flip[flip * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  }, T.flipDirections);
  T.sliceURFtoDLFParity = pruningTable(N_SLICE2 * N_URFtoDLF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = ((i / 2 / N_SLICE2) | 0);
    return (T.URFtoDLF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = pruningTable(N_SLICE2 * N_URtoDF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = ((i / 2 / N_SLICE2) | 0);
    return (T.URtoDF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceMove = new Uint16Array(N_SLICE1 * 18);
  for (let slice = 0; slice < N_SLICE1; slice++) {
    for (let m = 0; m < 18; m++) {
      T.sliceMove[slice * 18 + m] = Math.floor(T.FRtoBR[slice * 24 * 18 + m] / 24);
    }
  }
  T.ready = true;
}

// ---------------------------------------------------------------- the search

/**
 * The shortest solution of `cube` the search finds: phase 1 by iterative deepening to the subgroup <U, D, R2, F2, L2,
 * B2>, then for each phase-1 solution phase 2 inside the moves left. With `first` it stops at its first solution (as
 * cubejs's solve does); otherwise it goes on for shorter ones until `nodes` are spent. {moves, nodes}; moves null when
 * none fits maxLength.
 * Improvement callers may keep a checkpoint for the same oriented cube and
 * mode. A matching ceiling resumes after the last fully searched depth.
 * nodes includes that prefix, and reused gives its previously paid visits.
 */
export function solve(cube, { maxLength = 22, nodes = Infinity, first = false, checkpoint, late = false } = {}) {
  initTables();
  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = COORD.URFtoDLF.get(cube);
  const urtoul0 = COORD.URtoUL.get(cube);
  const ubtodf0 = COORD.UBtoDF.get(cube);

  const moves1 = late ? lateNext : NEXT1;
  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (flip, twist, slice) => Math.max(T.sliceFlip[N_SLICE1 * flip + slice], T.sliceTwist[N_SLICE1 * twist + slice]);
  const dist2 = (urtodf, urftodlf, frtobr, parity) =>
    Math.max(T.sliceURtoDFParity[(N_SLICE2 * urtodf + frtobr) * 2 + parity], T.sliceURFtoDLFParity[(N_SLICE2 * urftodlf + frtobr) * 2 + parity]);

  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++spent > nodes) {
      stop = true;
      return false;
    }
    const offset = frtobr*2 + parity;
    if (T.sliceURFtoDLFParity[48*urftodlf + offset] > togo ||
        T.sliceURtoDFParity[48*urtodf + offset] > togo) return false;
    if (togo === 0) return true;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, T.URtoDF[urtodf * 18 + m], T.URFtoDLF[urftodlf * 18 + m], T.FRtoBR[frtobr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let urftodlf = urftodlf0;
    let frtobr = frtobr0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = T.URFtoDLF[urftodlf * 18 + m];
      frtobr = T.FRtoBR[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = T.URtoUL[urtoul * 18 + m];
      ubtodf = T.UBtoDF[ubtodf * 18 + m];
    }
    const urtodf = T.merge[urtoul * 336 + ubtodf];
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, frtobr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodes) {
      stop = true;
      return;
    }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (first || late) {
      if (dist1(flip, twist, slice) > togo) return;
      const next = moves1[last];
      const childDepth = togo - 1;
      const si = slice * 18, ti = twist * 18, fi = flip * 18;
      for (let k = 0; k < next.length; k++) {
        const m = next[k];
        const cs = T.sliceMove[si + m], ct = T.twist[ti + m];
        if (T.sliceTwist[ct * N_SLICE1 + cs] <= childDepth) {
          const cf = T.flip[fi + m];
          if (T.sliceFlip[cf * N_SLICE1 + cs] <= childDepth) {
            path[depth] = m;
            phase1(depth + 1, childDepth, cf, ct, cs, (m / 3) | 0);
            if (stop) return;
            continue;
          }
        }
        if (++spent > nodes) { stop = true; return; }
      }
      return;
    }
    const ti = twist * N_SLICE1 + slice, fi = flip * N_SLICE1 + slice;
    const twistBound = T.sliceTwist[ti], flipBound = T.sliceFlip[fi];
    if (twistBound > togo || flipBound > togo) return;
    let viable = legalMasks[last];
    if (twistBound === togo) viable &= T.twistDirections.down[ti];
    else if (twistBound === togo - 1) viable &= ~T.twistDirections.up[ti];
    if (flipBound === togo) viable &= T.flipDirections.down[fi];
    else if (flipBound === togo - 1) viable &= ~T.flipDirections.up[fi];
    const ranks = moveRanks[last];
    let nextRank = 0;
    while (viable) {
      const m = 31 - Math.clz32(viable & -viable);
      viable &= viable - 1;
      const rank = ranks[m];
      spent += rank - nextRank;
      if (spent > nodes) { stop = true; return; }
      nextRank = rank + 1;
      path[depth] = m;
      phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m],
        T.sliceMove[slice * 18 + m], Math.floor(m / 3));
      if (stop) return;
    }
    spent += NEXT1[last].length - nextRank;
    if (spent > nodes) stop = true;
  }

  let startDepth = late ? 12 : 0;
  if (checkpoint?.ceiling === maxLength && checkpoint.nodes <= nodes) {
    startDepth = checkpoint.depth;
    spent = checkpoint.nodes;
    best = checkpoint.best;
    if (best) bestLen = best.length;
  }
  const reused = spent;
  for (let d1 = startDepth; d1 < bestLen && !stop; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6);
    if (checkpoint && !stop) {
      checkpoint.ceiling = maxLength;
      checkpoint.depth = d1 + 1;
      checkpoint.nodes = spent;
      checkpoint.best = best;
    }
  }
  return { moves: best, nodes: Math.min(spent, nodes), reused };
}

// Bucket fixed-width prefixes by the residual's two phase-one lower bounds.
export function rankEndpoints(cube, width, count, budget) {
  initTables();
  const bins=Array.from({length:192},()=>[]);
  let visits=0;
  function walk(d,last,t,f,s,code) {
    if (visits>=budget) return;
    visits++;
    if(d===width){
      const a=T.sliceTwist[t*495+s], b=T.sliceFlip[f*495+s];
      const k=16*Math.max(a,b)+Math.min(a,b);
      if(bins[k].length<count)bins[k].push(code);
      return;
    }
    for(const m of NEXT1[last]){
      if(visits>=budget)return;
      walk(d+1,Math.floor(m/3),T.twist[18*t+m],T.flip[18*f+m],T.sliceMove[18*s+m],code*19+m+1);
    }
  }
  walk(0,6,COORD.twist.get(cube),COORD.flip.get(cube),Math.floor(COORD.FRtoBR.get(cube)/24),0);
  return {codes:bins.flat().slice(0,count),visits};
}

// Score the complete word after expanding the strongest shallow stems.
// Length ties retain ranked stem order and then the numeric suffix order.
export function rankLongEndpoints(cube, stem, width, stems, count, budget) {
  const ranked = rankEndpoints(cube,stem,stems,budget);
  let visits = ranked.visits;
  const bins = Array.from({length:192},()=>[]);
  function extend(path, left, last, t, f, s) {
    if (visits>=budget) return;
    visits++;
    if (left===0) {
      const a=T.sliceTwist[t*495+s], b=T.sliceFlip[f*495+s];
      const bin=bins[16*Math.max(a,b)+Math.min(a,b)];
      if (bin.length<count) bin.push(path);
      return;
    }
    for (const m of NEXT1[last]) {
      if (visits>=budget)return;
      extend(19*path+m+1,left-1,Math.floor(m/3),T.twist[18*t+m],T.flip[18*f+m],T.sliceMove[18*s+m]);
    }
  }
  const rootT=COORD.twist.get(cube),rootF=COORD.flip.get(cube),rootS=Math.floor(COORD.FRtoBR.get(cube)/24);
  for (const code of ranked.codes) {
    if (visits>=budget) break;
    let t=rootT, f=rootF, s=rootS;
    for(let place=19**(stem-1);place>=1;place/=19) {
      const m=Math.floor(code/place)%19-1;
      t=T.twist[18*t+m];f=T.flip[18*f+m];s=T.sliceMove[18*s+m];
    }
    extend(code,width-stem,Math.floor((code%19-1)/3),t,f,s);
  }
  return {codes:bins.flat().slice(0,count),visits};
}

// Independent bounded search used only after the frozen schedule returns.
export function searchEndpoint(cube, ceiling, budget, config) {
  initTables();
  const initial = [COORD.URFtoDLF.get(cube), COORD.FRtoBR.get(cube), cornerParity(cube),
    COORD.URtoUL.get(cube), COORD.UBtoDF.get(cube)];
  const path = [], bestState = {moves:null, length:ceiling+1};
  let visits=0, leafStop=0;
  function phase2(depth,left,e,c,s,p,last) {
    if(visits>=leafStop)return false;
    visits++;
    const bound=Math.max(T.sliceURtoDFParity[(24*e+s)*2+p],T.sliceURFtoDLFParity[(24*c+s)*2+p]);
    if(bound>left)return false;
    if(left===0)return true;
    for(const m of NEXT2[last]){
      if(visits>=leafStop)return false;
      path[depth]=m;
      if(phase2(depth+1,left-1,T.URtoDF[18*e+m],T.URFtoDLF[18*c+m],T.FRtoBR[18*s+m],
        PARITY_MOVE[p][m],Math.floor(m/3)))return true;
    }
    return false;
  }
  function finish(depth,last) {
    let [c,s,p,l,r]=initial;
    for(let i=0;i<depth;i++){
      const m=path[i];
      c=T.URFtoDLF[18*c+m];s=T.FRtoBR[18*s+m];p=PARITY_MOVE[p][m];
      l=T.URtoUL[18*l+m];r=T.UBtoDF[18*r+m];
    }
    const e=T.merge[336*l+r],low=Math.max(T.sliceURtoDFParity[(24*e+s)*2+p],T.sliceURFtoDLFParity[(24*c+s)*2+p]);
    leafStop=Math.min(budget,visits+config.leaf);
    for(let d=low;depth+d<bestState.length && visits<leafStop;d++)if(phase2(depth,d,e,c,s,p,last)){
      bestState.moves=path.slice(0,depth+d);bestState.length=depth+d;return;
    }
  }
  function search(depth,left,t,f,s,last) {
    if(visits>=budget)return;
    visits++;
    const ti=495*t+s, fi=495*f+s, a=T.sliceTwist[ti], b=T.sliceFlip[fi];
    if(a>left || b>left)return;
    if(left===0){
      if(!depth || !IN_MOVES2[path[depth-1]])finish(depth,last);
      return;
    }
    let mask=legalMasks[last];
    if(a===left)mask &= T.twistDirections.down[ti];
    else if(a===left-1)mask &= ~T.twistDirections.up[ti];
    if(b===left)mask &= T.flipDirections.down[fi];
    else if(b===left-1)mask &= ~T.flipDirections.up[fi];
    const shift=(config.offset+depth*5)%18;
    let ordered=(mask>>>shift)|((mask&((1<<shift)-1))<<(18-shift));
    const ranked=depth<config.rank ? [] : null;
    function descend(m) {
      path[depth]=m;
      search(depth+1,left-1,T.twist[18*t+m],T.flip[18*f+m],T.sliceMove[18*s+m],Math.floor(m/3));
    }
    while(ordered && visits<budget) {
      const bit=ordered&-ordered;ordered^=bit;
      const m=(31-Math.clz32(bit)+shift)%18;
      if(ranked){
        visits++;
        const ns=T.sliceMove[18*s+m], x=T.sliceTwist[495*T.twist[18*t+m]+ns], y=T.sliceFlip[495*T.flip[18*f+m]+ns];
        ranked.push([m,16*Math.max(x,y)+Math.min(x,y)]);
      }else descend(m);
    }
    if(ranked)for(const [m] of ranked.sort((u,v)=>u[1]-v[1])){
      if(visits>=budget)return;
      descend(m);
    }
  }
  const t=COORD.twist.get(cube),f=COORD.flip.get(cube),s=Math.floor(initial[1]/24);
  for(let d=config.start;d<bestState.length && visits<budget;d++)search(0,d,t,f,s,6);
  return {moves:bestState.moves,visits};
}


let phaseMasks;
export function phaseSliceRanks(rankMask) {
  if(!phaseMasks){
    phaseMasks=new Uint16Array(495);
    for(let s=0;s<495;s++){
      const ep=COORD.FRtoBR.set(new Cube(),s*24).ep;
      let bits=0;
      for(let j=0;j<12;j++)if(ep[j]>=8)bits|=1<<j;
      phaseMasks[s]=rankMask[bits];
    }
  }
  return phaseMasks;
}
// Independent bounded search used only after the frozen schedule returns.
export function atlasEndpoint(cube, ceiling, budget, config, allows) {
  initTables();
  const initial = [COORD.URFtoDLF.get(cube), COORD.FRtoBR.get(cube), cornerParity(cube),
    COORD.URtoUL.get(cube), COORD.UBtoDF.get(cube)];
  const path = [], bestState = {moves:null, length:ceiling+1};
  let visits=0, leafStop=0;
  function phase2(depth,left,e,c,s,p,last) {
    if(visits>=leafStop)return false;
    visits++;
    const bound=Math.max(T.sliceURtoDFParity[(24*e+s)*2+p],T.sliceURFtoDLFParity[(24*c+s)*2+p]);
    if(bound>left)return false;
    if(left===0)return true;
    for(const m of NEXT2[last]){
      if(visits>=leafStop)return false;
      path[depth]=m;
      if(phase2(depth+1,left-1,T.URtoDF[18*e+m],T.URFtoDLF[18*c+m],T.FRtoBR[18*s+m],
        PARITY_MOVE[p][m],Math.floor(m/3)))return true;
    }
    return false;
  }
  function finish(depth,last) {
    let [c,s,p,l,r]=initial;
    for(let i=0;i<depth;i++){
      const m=path[i];
      c=T.URFtoDLF[18*c+m];s=T.FRtoBR[18*s+m];p=PARITY_MOVE[p][m];
      l=T.URtoUL[18*l+m];r=T.UBtoDF[18*r+m];
    }
    const e=T.merge[336*l+r],low=Math.max(T.sliceURtoDFParity[(24*e+s)*2+p],T.sliceURFtoDLFParity[(24*c+s)*2+p]);
    leafStop=Math.min(budget,visits+config.leaf);
    for(let d=low;depth+d<bestState.length && visits<leafStop;d++)if(phase2(depth,d,e,c,s,p,last)){
      bestState.moves=path.slice(0,depth+d);bestState.length=depth+d;return;
    }
  }
  function search(depth,left,t,f,s,last) {
    if(visits>=budget)return;
    visits++;
    const ti=495*t+s, fi=495*f+s, a=T.sliceTwist[ti], b=T.sliceFlip[fi];
    if(a>left || b>left)return;
    if(left>=config.gate && left<=7 && !allows(t,f,s,left))return;
    if(left===0){
      if(!depth || !IN_MOVES2[path[depth-1]])finish(depth,last);
      return;
    }
    let mask=legalMasks[last];
    if(a===left)mask &= T.twistDirections.down[ti];
    else if(a===left-1)mask &= ~T.twistDirections.up[ti];
    if(b===left)mask &= T.flipDirections.down[fi];
    else if(b===left-1)mask &= ~T.flipDirections.up[fi];
    const shift=(config.offset+depth*5)%18;
    let ordered=(mask>>>shift)|((mask&((1<<shift)-1))<<(18-shift));
    const ranked=depth<config.rank ? [] : null;
    function descend(m) {
      path[depth]=m;
      search(depth+1,left-1,T.twist[18*t+m],T.flip[18*f+m],T.sliceMove[18*s+m],Math.floor(m/3));
    }
    while(ordered && visits<budget) {
      const bit=ordered&-ordered;ordered^=bit;
      const m=(31-Math.clz32(bit)+shift)%18;
      if(ranked){
        visits++;
        const ns=T.sliceMove[18*s+m], x=T.sliceTwist[495*T.twist[18*t+m]+ns], y=T.sliceFlip[495*T.flip[18*f+m]+ns];
        ranked.push([m,16*Math.max(x,y)+Math.min(x,y)]);
      }else descend(m);
    }
    if(ranked)for(const [m] of ranked.sort((u,v)=>u[1]-v[1])){
      if(visits>=budget)return;
      descend(m);
    }
  }
  const t=COORD.twist.get(cube),f=COORD.flip.get(cube),s=Math.floor(initial[1]/24);
  for(let d=config.start;d<bestState.length && visits<budget;d++)search(0,d,t,f,s,6);
  return {moves:bestState.moves,visits};
}

export function bridgePriority(cube) {
  initTables();
  const s = Math.floor(COORD.FRtoBR.get(cube)/24);
  const a = T.sliceTwist[495*COORD.twist.get(cube)+s], b = T.sliceFlip[495*COORD.flip.get(cube)+s];
  return 16*Math.max(a,b)+Math.min(a,b);
}
