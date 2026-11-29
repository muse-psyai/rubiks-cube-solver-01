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
const SWEEP_NODES = 500_000;
const DEEP_NODES = 10_000_000;
const IMPROVEMENT_CAP = 660_000_000;
const BASE_VIEWS = [0, 1, 2, 3, 6, 7];
const DEEP_FIRST = [5, 28];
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
  item.saved = new Uint8Array(48);
  item.deepOrder = [];
  item.d = 0;
}
function tryView(item, v, allowance) {
  if (remaining < allowance) return 0;
  const k = Math.floor(v / 2);
  const inverse = v % 2;
  const reconstruction = inverse ? item.safety : item.forward;
  const view = new Cube().apply(rotateMoves(reconstruction, orientations[k]));
  const result = solve(view, { maxLength: item.best.length - 1, nodes: allowance, first: false });
  remaining -= result.nodes;
  if (result.moves === null) return 0;
  let candidate = rotateMoves(result.moves, undo[k]);
  if (inverse) candidate = invert(candidate);
  const answer = verified(item.cube, candidate);
  if (answer === null || answer.moves.length >= item.best.length) return 0;
  const saved = item.best.length - answer.moves.length;
  item.best = answer.moves;
  write(item.id, answer.text);
  return saved;
}
for (const item of cases) {
  for (const v of BASE_VIEWS) {
    if (item.best.length > 14) item.saved[v] = tryView(item, v, BASE_NODES);
  }
}
for (const item of cases) {
  for (const v of sweepViews) {
    if (item.best.length <= 16) break;
    item.saved[v] = tryView(item, v, SWEEP_NODES);
  }
  item.deepOrder = DEEP_FIRST.concat(
    Array.from({ length: 48 }, (_, v) => v)
      .filter(v => !DEEP_FIRST.includes(v))
      .sort((a, b) => item.saved[b] - item.saved[a] || a - b)
  );
}
while (remaining >= DEEP_NODES) {
  let selected = null;
  for (const item of cases) {
    const m = item.best.length;
    const limit = m <= 17 ? 0 : m <= 19 ? 8 : 1;
    if (item.d >= limit) continue;
    if (selected === null || item.d < selected.d ||
        (item.d === selected.d && (m < selected.best.length ||
          (m === selected.best.length && item.numericId < selected.numericId)))) {
      selected = item;
    }
  }
  if (selected === null) break;
  tryView(selected, selected.deepOrder[selected.d], DEEP_NODES);
  selected.d++;
}
