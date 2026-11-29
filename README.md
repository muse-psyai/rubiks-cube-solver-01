# Rubik's Cube Solver — make.fun entry

Entry for the make.fun bounty "Build the best Rubik's Cube solver, 29 November 2026"
(competition `rubiks-cube-solver-01-run-20261129`).

A two-phase solver (Kociemba-style, built on the MIT-licensed cubejs port shipped
in the competition kit as the house baseline) with a deterministic improvement
pass: after securing a verified solution for every cube, it searches deeper
across rotated and inverted views under fixed node budgets (never wall-clock),
keeping only verified strictly-shorter solutions.

Run: `node main.ts` with `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` set
(defaults `/input`, `/output`). Node 22, no dependencies.
