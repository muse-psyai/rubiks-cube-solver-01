// Derived from make.fun's two-phase 1.0.0 (MIT), itself derived from cubejs 1.3.2 (MIT).
// New work Copyright (c) 2026. Licensed under the MIT License; see LICENSE and NOTICE.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Cube, moveName, parseMoves } from './cube.mjs';
import { initTables, solve } from './twophase.mjs';

const input = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const output = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const nodes = 5_000_000;
const rotation = [1, 2, 0, 4, 5, 3]; // U -> R -> F -> U; D -> L -> B -> D
const invert = moves => moves.slice().reverse().map(m => Math.floor(m / 3) * 3 + 2 - m % 3);
function rotate(moves, count) {
  return moves.map(m => {
    let face = Math.floor(m / 3);
    for (let i = 0; i < count; i++) face = rotation[face];
    return face * 3 + m % 3;
  });
}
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
for (const item of cases) {
  for (let j = 0; j < 3 && item.best.length > 14; j++) {
    for (let inverse = 0; inverse < 2 && item.best.length > 14; inverse++) {
      const reconstruction = inverse ? item.safety : invert(item.safety);
      const view = new Cube().apply(rotate(reconstruction, j));
      const result = solve(view, { maxLength: item.best.length - 1, nodes, first: false }).moves;
      if (result === null) continue;
      let candidate = rotate(result, (3 - j) % 3);
      if (inverse) candidate = invert(candidate);
      const answer = verified(item.cube, candidate);
      if (answer !== null && answer.moves.length < item.best.length) {
        item.best = answer.moves;
        write(item.id, answer.text);
      }
    }
  }
}
