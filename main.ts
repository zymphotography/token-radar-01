// Token Radar (token-radar-01): Node 22, standard library only.
//
// Reads the sealed snapshot at /input/snapshot.json (or --input <file|dir>),
// accounts for every protocol in it, ranks the pre-token ones with the peer
// models in lib/model.ts, and writes /output/board.json, /output/data.js,
// /output/dashboard/, /output/screenshots/ and finally /output/dossier.json
// via the vendored make.fun library. Two runs on the same snapshot produce
// byte-identical output (fixed CV seed, sorted iteration, no clock reads).
//
// Local run:  MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory>\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: board refused by self-check: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length} images: hand in 3 (board, detail, filtered)\n`);
  process.exit(1);
}

// Dossier last: the scorer rebuilds it from /output and compares bytes.
writeFileSync(join(out, 'dossier.json'), buildDossier(out, {
  text_max_bytes: 65536,
  screenshots: { max: 4, max_bytes: 524288 },
  dashboard: { max_files: 400, max_bytes: 4194304 },
}));

const a = radar.accounting;
process.stdout.write(
  `token radar: ${a.total} accounted = ${a.ranked} ranked + ${a.token_trades} token trades + ${a.structural} structural; ` +
  `watchlist ${a.watchlist_ranked}/${a.watchlist_total}\n` +
  `token radar: odds CV AUC ${radar.odds_model.cv_auc} Brier ${radar.odds_model.cv_brier}; ` +
  `valuation CV median ratio ${radar.valuation.cv_median_ratio}\n` +
  `token radar: wrote board.json (${board.length} rows), data.js, dashboard/, screenshots/ (${shots.length}) and dossier.json to ${out}\n`,
);
