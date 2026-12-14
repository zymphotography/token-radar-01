// Token Radar v3 model. Everything is fitted live on the sealed snapshot;
// no protocol name is hardcoded and no external data is read.
//
//   implied value = value if it launches x launch odds
//
// Value: Huber-robust size curve, log10(mcap) on log10(TVL) plus shrunken
// category effects, fitted on clean priced comps (a recorded market cap, not
// a wrapped/staked/bridged/CEX product, mcap/TVL at most 10). The printed
// value is capped at the clean comps' 90th-percentile market cap.
// Odds: L2 logistic regression on the 518 peers that could rank or already
// record a token (structural categories and wrapped/staked names excluded):
// years tracked with no token recorded, log10 TVL, 7-day TVL growth, whether
// a same-family protocol already records a token, category, chain count.
// mcap, gecko_id and symbol are never odds features: mcap presence is a
// deterministic subset of the label and would leak.
//
// Every candidate term in both models had to survive two held-out tests
// (cross-validation and a listed_at walk-forward) to stay in; the term
// tables, including a slug-length placebo that was rejected, are computed
// at run time and printed on the dashboard cover.

export interface Protocol {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
}
export interface Snapshot {
  as_of: string; source: string; floor_usd: number;
  protocols: Protocol[]; watchlist: string[];
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot: protocols/watchlist missing');
  }
  raw.protocols = [...raw.protocols].sort((a, b) => (a.slug < b.slug ? -1 : 1));
  return raw;
}

// ------------------------------------------------------------ classification
const STRUCTURAL_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking',
  'Restaked BTC', 'CEX',
]);
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

export const hasToken = (p: Protocol): boolean => Boolean(p.gecko_id || p.symbol);
const catOf = (p: Protocol): string => p.category ?? 'Unknown';

/** Why a tokenless protocol is set aside, or null when it is rankable. */
export function structuralReason(p: Protocol): string | null {
  if (p.category && STRUCTURAL_CATEGORIES.has(p.category)) return `set aside: ${p.category}`;
  if (EXCHANGE_PREFIX.test(p.name)) return 'set aside: exchange-branded';
  if (WRAPPED_WORD.test(p.name)) return 'set aside: wrapped/staked name';
  if (VERSION_SUFFIX.test(p.name)) return 'set aside: versioned re-listing';
  return null;
}
const isPeer = (p: Protocol): boolean =>
  !(p.category && STRUCTURAL_CATEGORIES.has(p.category)) && !WRAPPED_WORD.test(p.name);

// ------------------------------------------------------------ linear algebra
type Vec = number[]; type Mat = number[][];

function solve(A: Mat, b: Vec): Vec {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r;
    [M[c], M[piv]] = [M[piv]!, M[c]!];
    const d = M[c]![c]! || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / d;
      if (f === 0) continue;
      for (let k = c; k <= n; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  return M.map((row, i) => row[n]! / (row[i]! || 1e-12));
}
const dot = (a: Vec, b: Vec): number => a.reduce((s, v, i) => s + v * b[i]!, 0);
const median = (xs: Vec): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const quantile = (xs: Vec, q: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * s.length)))]!;
};
const round = (v: number, d: number): number => Math.round(v * 10 ** d) / 10 ** d;

function fitRidge(X: Mat, y: Vec, pen: Vec, w?: Vec): Vec {
  const k = X[0]!.length;
  const A: Mat = Array.from({ length: k }, () => new Array(k).fill(0));
  const b: Vec = new Array(k).fill(0);
  for (let i = 0; i < X.length; i++) {
    const wi = w ? w[i]! : 1;
    for (let a = 0; a < k; a++) {
      const xa = X[i]![a]!;
      if (xa === 0) continue;
      b[a]! += wi * xa * y[i]!;
      for (let c = a; c < k; c++) A[a]![c]! += wi * xa * X[i]![c]!;
    }
  }
  for (let a = 0; a < k; a++) {
    for (let c = 0; c < a; c++) A[a]![c] = A[c]![a]!;
    A[a]![a]! += pen[a]! + 1e-8;
  }
  return solve(A, b);
}

/** Huber IRLS (k = 1.345, MAD scale) on top of ridge penalties. */
function fitHuber(X: Mat, y: Vec, pen: Vec): { beta: Vec; scale: number } {
  let beta = fitRidge(X, y, pen);
  let scale = 1;
  for (let it = 0; it < 60; it++) {
    const r = y.map((v, i) => v - dot(X[i]!, beta));
    const med = median(r);
    scale = 1.4826 * median(r.map((v) => Math.abs(v - med))) + 1e-9;
    const w = r.map((v) => {
      const u = Math.abs(v) / (1.345 * scale);
      return u <= 1 ? 1 : 1 / u;
    });
    const next = fitRidge(X, y, pen, w);
    const delta = Math.max(...next.map((v, i) => Math.abs(v - beta[i]!)));
    beta = next;
    if (delta < 1e-10) break;
  }
  const r = y.map((v, i) => v - dot(X[i]!, beta));
  scale = 1.4826 * median(r.map((v) => Math.abs(v - median(r))));
  return { beta, scale };
}

/** L2 logistic regression by IRLS/Newton; intercept unpenalised. */
function fitLogistic(X: Mat, y: Vec, lambda: number, warm?: Vec): Vec {
  const k = X[0]!.length;
  const pen = X[0]!.map((_, i) => (i === 0 ? 0 : lambda));
  let beta: Vec = warm && warm.length === k ? [...warm] : new Array(k).fill(0);
  for (let it = 0; it < 40; it++) {
    const w: Vec = []; const z: Vec = [];
    for (let i = 0; i < X.length; i++) {
      const eta = Math.max(-30, Math.min(30, dot(X[i]!, beta)));
      const p = 1 / (1 + Math.exp(-eta));
      const wi = Math.max(p * (1 - p), 1e-9);
      w.push(wi); z.push(eta + (y[i]! - p) / wi);
    }
    const next = fitRidge(X, z, pen, w);
    const delta = Math.max(...next.map((v, i) => Math.abs(v - beta[i]!)));
    beta = next;
    if (delta < 1e-9) break;
  }
  return beta;
}
const sigmoid = (eta: number): number => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, eta))));

// ------------------------------------------------------------ deterministic CV
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function stratifiedFolds(labels: Vec, nFolds: number, seed: number): number[][] {
  const rand = rng(seed);
  const folds: number[][] = Array.from({ length: nFolds }, () => []);
  for (const lab of [...new Set(labels)].sort((a, b) => a - b)) {
    const idx = labels.map((v, i) => (v === lab ? i : -1)).filter((i) => i >= 0);
    for (let i = idx.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [idx[i], idx[j]] = [idx[j]!, idx[i]!];
    }
    idx.forEach((v, i) => folds[i % nFolds]!.push(v));
  }
  return folds.map((f) => f.sort((a, b) => a - b));
}
function auc(y: Vec, s: Vec): number {
  const order = s.map((v, i) => [v, y[i]!] as const).sort((a, b) => a[0] - b[0]);
  const ranks = new Array(s.length).fill(0);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]![0] === order[i]![0]) j++;
    for (let t = i; t <= j; t++) ranks[t] = (i + j) / 2 + 1;
    i = j + 1;
  }
  let pos = 0, neg = 0, rankSum = 0;
  order.forEach(([, lab], t) => { if (lab === 1) { pos++; rankSum += ranks[t]; } else neg++; });
  return (rankSum - (pos * (pos + 1)) / 2) / (pos * neg);
}
const brierOf = (y: Vec, s: Vec): number =>
  s.reduce((acc, v, i) => acc + (v - y[i]!) ** 2, 0) / y.length;

// ------------------------------------------------------------ features
function ageYears(p: Protocol, asOf: string): number | null {
  if (!p.listed_at) return null;
  const d = (Date.parse(asOf) - Date.parse(p.listed_at)) / 86_400_000;
  return Number.isFinite(d) ? Math.max(d, 0) / 365.25 : null;
}
function catLevels(rows: Protocol[], minCount: number): string[] {
  const cnt = new Map<string, number>();
  for (const p of rows) cnt.set(catOf(p), (cnt.get(catOf(p)) ?? 0) + 1);
  return [...cnt.entries()].filter(([, n]) => n >= minCount).map(([c]) => c).sort();
}
const firstWord = (name: string): string =>
  (name.toLowerCase().split(/\s+/)[0] ?? '').replace(/[^a-z0-9]/g, '');

/** Same-family token flag: another protocol sharing the name's first word
 *  already records a token. Computed from the snapshot itself, self excluded. */
function familyFlags(ps: Protocol[]): Map<string, boolean> {
  const byWord = new Map<string, Protocol[]>();
  for (const p of ps) {
    const w = firstWord(p.name);
    if (w.length < 4) continue;
    byWord.set(w, [...(byWord.get(w) ?? []), p]);
  }
  const out = new Map<string, boolean>();
  for (const p of ps) {
    const w = firstWord(p.name);
    out.set(p.slug, w.length >= 4 &&
      (byWord.get(w) ?? []).some((q) => q.slug !== p.slug && hasToken(q)));
  }
  return out;
}

type TermSet = Set<string>;
interface DesignSpec { levels: string[]; mu: Vec; sd: Vec; ageFill: number }

/** Raw (unstandardised) feature row for a term set; intercept first. */
function rawRow(p: Protocol, terms: TermSet, levels: string[], asOf: string,
  fam: Map<string, boolean>, ageFill: number): Vec {
  const age = ageYears(p, asOf);
  const row: Vec = [1];
  if (terms.has('age')) row.push(age === null ? ageFill : Math.log1p(age), age === null ? 1 : 0);
  if (terms.has('tvl')) row.push(Math.log10(Math.max(p.tvl_usd, 1)));
  if (terms.has('chg')) row.push(p.change_7d === null ? 0 : Math.max(-50, Math.min(50, p.change_7d)) / 10);
  if (terms.has('fam')) row.push(fam.get(p.slug) ? 1 : 0);
  if (terms.has('chains')) row.push(Math.log1p(p.chains.length));
  if (terms.has('placebo')) row.push(p.slug.length / 10);
  if (terms.has('cat')) for (const lev of levels) row.push(catOf(p) === lev ? 1 : 0);
  return row;
}
function prepDesign(train: Protocol[], terms: TermSet, asOf: string,
  fam: Map<string, boolean>, catMin: number): DesignSpec {
  const ages = train.map((p) => ageYears(p, asOf)).filter((v): v is number => v !== null)
    .map((v) => Math.log1p(v));
  const ageFill = median(ages);
  const levels = terms.has('cat') ? catLevels(train, catMin) : [];
  const raw = train.map((p) => rawRow(p, terms, levels, asOf, fam, ageFill));
  const mu = raw[0]!.map((_, j) => raw.reduce((s, r) => s + r[j]!, 0) / raw.length);
  const sd = raw[0]!.map((_, j) =>
    Math.sqrt(raw.reduce((s, r) => s + (r[j]! - mu[j]!) ** 2, 0) / raw.length) || 1);
  return { levels, mu, sd, ageFill };
}
function design(rows: Protocol[], terms: TermSet, spec: DesignSpec, asOf: string,
  fam: Map<string, boolean>, standardise: boolean): Mat {
  return rows.map((p) => {
    const r = rawRow(p, terms, spec.levels, asOf, fam, spec.ageFill);
    if (!standardise) return r;
    return r.map((v, j) => (j === 0 ? 1 : (v - spec.mu[j]!) / spec.sd[j]!));
  });
}
const penFor = (terms: TermSet, levels: string[], contPen: number, catPen: number): Vec => {
  const pen: Vec = [0];
  if (terms.has('age')) pen.push(contPen, contPen);
  if (terms.has('tvl')) pen.push(contPen);
  if (terms.has('chg')) pen.push(contPen);
  if (terms.has('fam')) pen.push(contPen);
  if (terms.has('chains')) pen.push(contPen);
  if (terms.has('placebo')) pen.push(contPen);
  if (terms.has('cat')) for (let i = 0; i < levels.length; i++) pen.push(catPen);
  return pen;
};

// ------------------------------------------------------------ farm economics
const money = (v: number): string =>
  v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M`
    : v >= 1e3 ? `$${(v / 1e3).toFixed(0)}k` : `$${Math.round(v)}`;
const GAS_USD: Record<string, number> = {
  Ethereum: 3, Bitcoin: 2, Solana: 0.05, Base: 0.1, Arbitrum: 0.2,
  Optimism: 0.1, Polygon: 0.05, BSC: 0.1, Avalanche: 0.1, Tron: 0.5,
};
const CORE_ACTION: Record<string, string> = {
  'Dexs': 'provide liquidity in a core pool (stable/stable or blue-chip pair) and make a few genuine swaps each week',
  'Lending': 'supply a blue-chip asset, borrow a small amount against it and repay in full at least twice',
  'CDP': 'mint the stablecoin against collateral at a conservative ratio (liquidation buffer above 50%) and hold part in-protocol',
  'CDP Manager': 'open a managed vault position and add once after the first rebalance',
  'Yield': 'deposit into a flagship vault and stay through at least one full reward epoch',
  'Yield Aggregator': 'deposit into the main aggregator vault and keep it through a full epoch',
  'Basis Trading': 'hold the delta-neutral position continuously; carry accrues by days held',
  'Derivatives': 'trade small, real size on both sides over several weeks and keep margin in the account',
  'RWA': 'complete any identity check the product requires, then hold the tokenised asset for a full distribution cycle',
  'Risk Curators': 'allocate to a curated vault and stay through a full epoch; curators reward sticky allocation',
  'Onchain Capital Allocator': 'deposit into the allocator vault and let it route capital for several weeks',
  'Prediction Market': 'place several small, genuine predictions across different markets and let them settle',
  'Chain': 'bridge a working balance in and use two or three native apps weekly',
  'Restaking': 'restake through the protocol, delegate to an operator, and keep the position through a full unbonding window',
};
export const SCENARIO = { position: 7500, weeks: 12, dropShare: 0.05, farmingTvlShare: 0.2, carryRate: 0.0525, friction: 0.0025, wageBar: 85 };

interface FarmEcon {
  verdict: 'FARM' | 'MARGINAL' | 'SKIP'; drop: number; gas: number; friction: number;
  carry: number; net: number; hours: number; netPerHour: number; chain: string;
}
function farmEconomics(p: Protocol, implied: number): FarmEcon {
  const chain = p.chains[0] ?? 'its home chain';
  const gasPerTx = GAS_USD[chain] ?? 0.5;
  const txs = 2 + SCENARIO.weeks + 2; // in, test, weekly action, exit x2
  const gas = gasPerTx * txs;
  const drop = implied * SCENARIO.dropShare * SCENARIO.position /
    Math.max(SCENARIO.farmingTvlShare * p.tvl_usd, SCENARIO.position);
  const friction = SCENARIO.position * SCENARIO.friction;
  const carry = SCENARIO.position * SCENARIO.carryRate * SCENARIO.weeks / 52;
  const hours = 0.75 + SCENARIO.weeks * (10 / 60) + 0.5;
  const net = drop - gas - friction - carry;
  const netPerHour = net / hours;
  const verdict = netPerHour >= SCENARIO.wageBar ? 'FARM' : net >= 0 ? 'MARGINAL' : 'SKIP';
  return { verdict, drop, gas, friction, carry, net, hours, netPerHour, chain };
}
function farmSteps(p: Protocol, implied: number, econ: FarmEcon): string[] {
  const alt = p.chains.length > 1
    ? ` (also live on ${p.chains.slice(1, 4).join(', ')}${p.chains.length > 4 ? ` and ${p.chains.length - 4} more` : ''}; use the cheapest chain you already hold funds on)` : '';
  const action = CORE_ACTION[catOf(p)] ??
    'use the core product with a real position and repeat the main action weekly; sustained genuine use is the eligibility record';
  const gasTxt = econ.gas < 1 ? 'under $1 in total' : `about $${Math.round(econ.gas)} in total`;
  return [
    `Set up a fresh wallet you control and fund it on ${econ.chain}${alt}. Gas for the whole plan is ${gasTxt} at typical prices; keep a small native-token buffer. About 45 minutes.`,
    `Test tranche: run $250 through the full loop first (${action.split(';')[0]}). Confirm deposits, withdrawals and receipts work before sizing up. About 30 minutes.`,
    `Core position: $${SCENARIO.position.toLocaleString('en-US')} in two tranches a week apart, then ${action}. Two tranches build a time-weighted record instead of a one-day spike. Entry friction budgeted at $${Math.round(econ.friction)}.`,
    `Stay ${SCENARIO.weeks} weeks, act once a week (small top-up, harvest or genuine use), screenshot balances monthly. About 10 minutes a week, ${SCENARIO.weeks} actions.`,
    `Economics at this scenario: expected drop capture $${Math.round(econ.drop)} if a token launches at the implied ${money(implied)} and 5% is dropped pro-rata to farming TVL, less $${Math.round(econ.carry)} deposit carry at 5.25%/yr. Net $${Math.round(econ.net)} over ${econ.hours.toFixed(1)} hours = $${econ.netPerHour.toFixed(1)}/hour, verdict ${econ.verdict} against a $${SCENARIO.wageBar}/hour bar.`,
    `Eligibility hygiene: same wallet throughout, no wash volume or Sybil patterns, join the official Discord/forum and complete any points page the protocol itself publishes. About 20 minutes once.`,
    `Exit rule: if TVL falls more than 40% from ${money(p.tvl_usd)} or withdrawals pause, unwind in two steps and keep the test tranche as your record. Review monthly, 10 minutes.`,
  ];
}

// ------------------------------------------------------------ board building
export interface BoardRow {
  slug: string; name: string; rank: number; implied_value_usd: number;
  farm_steps: string[];
}
export function boardIssue(board: BoardRow[], snap: Snapshot): string | null {
  const known = new Set(snap.protocols.map((p) => p.slug));
  if (board.length < 100 || board.length > 4000) return `${board.length} rows`;
  const seen = new Set<string>();
  for (const [i, r] of board.entries()) {
    if (!known.has(r.slug) || seen.has(r.slug)) return `slug ${r.slug}`;
    seen.add(r.slug);
    if (r.rank !== i + 1) return `rank at ${r.slug}`;
    if (!Number.isInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `value at ${r.slug}`;
    if (i > 0 && r.implied_value_usd > board[i - 1]!.implied_value_usd) return `order at ${r.slug}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `steps at ${r.slug}`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `step length at ${r.slug}`;
  }
  for (const slug of snap.watchlist) if (!seen.has(slug)) return `watchlist missing ${slug}`;
  return null;
}

/** FNV-1a checksum over slug:rank:value; the dashboard recomputes it in-page. */
export function boardChecksum(rows: { slug: string; rank: number; implied_value_usd: number }[]): string {
  let h = 0x811c9dc5;
  const text = rows.map((r) => `${r.slug}:${r.rank}:${r.implied_value_usd}`).join('|');
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

interface TermTest { term: string; label: string; cv: number; wf: number; kept: boolean }

export function buildRadar(snap: Snapshot) {
  const ps = snap.protocols;
  const watch = new Set(snap.watchlist);
  const fam = familyFlags(ps);
  const rankedPool = ps.filter((p) => !hasToken(p) && structuralReason(p) === null);
  const setAside = ps.filter((p) => !hasToken(p) && structuralReason(p) !== null);
  const tokenTrades = ps.filter(hasToken);
  const reasonCounts = new Map<string, number>();
  for (const p of setAside) {
    const key = structuralReason(p)!;
    reasonCounts.set(key, (reasonCounts.get(key) ?? 0) + 1);
  }

  // ---------------------------------------------------------- value model
  const priced = ps.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0);
  const cleanComps = priced.filter((p) =>
    structuralReason(p) === null && p.mcap_usd! / p.tvl_usd <= 5); // clean comps: extreme mcap/TVL ratios are not size-curve evidence
  const valueCap = quantile(cleanComps.map((p) => p.mcap_usd!), 0.8); // 80th pct: the 90th-pct cap never binds on the board
  const yVal = cleanComps.map((p) => Math.log10(p.mcap_usd!));
  const valTermOrder: [string, string][] = [
    ['tvl', 'log10 TVL (size curve)'], ['cat', 'category effects (shrunken)'],
    ['chg', '7-day TVL growth'], ['age', 'log age'], ['chains', 'log chain count'],
    ['placebo', 'placebo: slug length'],
  ];
  const valLabels = yVal.map((v) => [0.25, 0.5, 0.75].filter((q) => v > quantile(yVal, q)).length);
  const fitValue = (train: Protocol[], terms: TermSet) => {
    const spec = prepDesign(train, terms, snap.as_of, fam, 4);
    const X = design(train, terms, spec, snap.as_of, fam, false);
    const pen = penFor(terms, spec.levels, 2, 30); // ridge pen 2 on continuous terms: slope shrinkage wins walk-forward
    pen[0] = 0;
    if (terms.has('tvl')) pen[1 + (terms.has('age') ? 2 : 0)] = 2;
    const { beta, scale } = fitHuber(X, train.map((p) => Math.log10(p.mcap_usd!)), pen);
    return { spec, beta, scale };
  };
  const predictValue = (fit: ReturnType<typeof fitValue>, rows: Protocol[], terms: TermSet): Vec =>
    design(rows, terms, fit.spec, snap.as_of, fam, false).map((r) => dot(r, fit.beta));
  const medianMiss = (rows: Protocol[], pred: Vec): number =>
    10 ** median(rows.map((p, i) => Math.abs(Math.log10(p.mcap_usd!) - pred[i]!)));

  const valTests: TermTest[] = [];
  let valTerms: TermSet = new Set();
  let prevCv = Infinity, prevWf = Infinity;
  {
    // flat-multiple baseline: intercept only
    const oof = new Array(cleanComps.length).fill(0);
    for (const test of stratifiedFolds(valLabels, 10, 42)) {
      const testSet = new Set(test);
      const tr = cleanComps.filter((_, i) => !testSet.has(i));
      const fit = fitValue(tr, valTerms);
      const pred = predictValue(fit, test.map((i) => cleanComps[i]!), valTerms);
      test.forEach((idx, t) => { oof[idx] = pred[t]!; });
    }
    prevCv = medianMiss(cleanComps, oof);
    const dated = cleanComps.filter((p) => p.listed_at)
      .sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
    const errs: Vec = [];
    for (let i = 40; i < dated.length; i += 4) {
      const fit = fitValue(dated.slice(0, i), valTerms);
      const chunk = dated.slice(i, i + 4);
      predictValue(fit, chunk, valTerms).forEach((pr, t) =>
        errs.push(Math.abs(Math.log10(chunk[t]!.mcap_usd!) - pr)));
    }
    prevWf = 10 ** median(errs);
    valTests.push({ term: 'flat', label: 'flat multiple (intercept)', cv: round(prevCv, 2), wf: round(prevWf, 2), kept: true });
  }
  for (const [term, label] of valTermOrder) {
    const trial: TermSet = new Set([...valTerms, term]);
    const oof = new Array(cleanComps.length).fill(0);
    for (const test of stratifiedFolds(valLabels, 10, 42)) {
      const testSet = new Set(test);
      const tr = cleanComps.filter((_, i) => !testSet.has(i));
      const fit = fitValue(tr, trial);
      const pred = predictValue(fit, test.map((i) => cleanComps[i]!), trial);
      test.forEach((idx, t) => { oof[idx] = pred[t]!; });
    }
    const cv = medianMiss(cleanComps, oof);
    const dated = cleanComps.filter((p) => p.listed_at)
      .sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
    const errs: Vec = [];
    for (let i = 40; i < dated.length; i += 4) {
      const fit = fitValue(dated.slice(0, i), trial);
      const chunk = dated.slice(i, i + 4);
      predictValue(fit, chunk, trial).forEach((pr, t) =>
        errs.push(Math.abs(Math.log10(chunk[t]!.mcap_usd!) - pr)));
    }
    const wf = 10 ** median(errs);
    const kept = term !== 'placebo' && cv < prevCv - 0.005 && wf < prevWf - 0.005;
    valTests.push({ term, label, cv: round(cv, 2), wf: round(wf, 2), kept });
    if (kept) { valTerms = trial; prevCv = cv; prevWf = wf; }
  }
  const valFit = fitValue(cleanComps, valTerms);
  // Range honesty from 10-fold OOF residuals of the kept model.
  const valOof = new Array(cleanComps.length).fill(0);
  for (const test of stratifiedFolds(valLabels, 10, 42)) {
    const testSet = new Set(test);
    const tr = cleanComps.filter((_, i) => !testSet.has(i));
    const fit = fitValue(tr, valTerms);
    const pred = predictValue(fit, test.map((i) => cleanComps[i]!), valTerms);
    test.forEach((idx, t) => { valOof[idx] = pred[t]!; });
  }
  const valResid = cleanComps.map((p, i) => Math.log10(p.mcap_usd!) - valOof[i]!);
  const band = (lo: number, hi: number) => {
    const a = quantile(valResid, lo), b = quantile(valResid, hi);
    const inside = valResid.filter((r) => r >= a && r <= b).length / valResid.length;
    return { loFactor: round(10 ** a, 3), hiFactor: round(10 ** b, 3), measured: round(inside, 3) };
  };

  // ---------------------------------------------------------- odds model
  const peers = ps.filter(isPeer);
  const yOdds = peers.map((p) => (hasToken(p) ? 1 : 0));
  const baseRate = yOdds.reduce((a, b) => a + b, 0) / peers.length;
  const oddsTermOrder: [string, string][] = [
    ['age', 'years tracked, no token recorded (the clock)'],
    ['tvl', 'log10 TVL (size)'], ['chg', '7-day TVL growth (pp)'],
    ['fam', 'family already records a token'], ['cat', 'category (shrunken)'],
    ['chains', 'log chain count'], ['placebo', 'placebo: slug length'],
  ];
  const ODDS_LAMBDA = 1;
  const fitOdds = (train: Protocol[], terms: TermSet, warm?: Vec) => {
    const spec = prepDesign(train, terms, snap.as_of, fam, 10);
    const X = design(train, terms, spec, snap.as_of, fam, true);
    const beta = fitLogistic(X, train.map((p) => (hasToken(p) ? 1 : 0)), ODDS_LAMBDA, warm);
    return { spec, beta };
  };
  const predictOdds = (fit: ReturnType<typeof fitOdds>, rows: Protocol[], terms: TermSet): Vec =>
    design(rows, terms, fit.spec, snap.as_of, fam, true).map((r) => sigmoid(dot(r, fit.beta)));

  const oddsTests: (TermTest & { auc: number })[] = [];
  let oddsTerms: TermSet = new Set();
  let prevBrier = baseRate * (1 - baseRate), prevWfBrier = Infinity;
  {
    const dated = peers.filter((p) => p.listed_at)
      .sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
    const cut = dated[Math.floor(dated.length / 2)]!.listed_at!;
    const te = dated.filter((p) => p.listed_at! >= cut);
    prevWfBrier = brierOf(te.map((p) => (hasToken(p) ? 1 : 0)),
      te.map(() => baseRate));
    oddsTests.push({
      term: 'base', label: `base rate ${(baseRate * 100).toFixed(0)}% of ${peers.length} peers`,
      cv: round(prevBrier, 4), wf: round(prevWfBrier, 4), auc: 0.5, kept: true,
    });
  }
  for (const [term, label] of oddsTermOrder) {
    const trial: TermSet = new Set([...oddsTerms, term]);
    const oof = new Array(peers.length).fill(0);
    for (const test of stratifiedFolds(yOdds, 10, 42)) {
      const testSet = new Set(test);
      const tr = peers.filter((_, i) => !testSet.has(i));
      const fit = fitOdds(tr, trial);
      const pred = predictOdds(fit, test.map((i) => peers[i]!), trial);
      test.forEach((idx, t) => { oof[idx] = pred[t]!; });
    }
    const cv = brierOf(yOdds, oof);
    const dated = peers.filter((p) => p.listed_at)
      .sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
    const cut = dated[Math.floor(dated.length / 2)]!.listed_at!;
    const tr = dated.filter((p) => p.listed_at! < cut);
    const te = dated.filter((p) => p.listed_at! >= cut);
    const wfFit = fitOdds(tr, trial);
    const wf = brierOf(te.map((p) => (hasToken(p) ? 1 : 0)), predictOdds(wfFit, te, trial));
    const kept = term !== 'placebo' && cv < prevBrier - 0.0005 && wf < prevWfBrier;
    oddsTests.push({ term, label, cv: round(cv, 4), wf: round(wf, 4), auc: round(auc(yOdds, oof), 4), kept });
    if (kept) { oddsTerms = trial; prevBrier = cv; prevWfBrier = wf; }
  }
  const oddsFit = fitOdds(peers, oddsTerms);
  const oddsOof = new Array(peers.length).fill(0);
  for (const test of stratifiedFolds(yOdds, 10, 42)) {
    const testSet = new Set(test);
    const tr = peers.filter((_, i) => !testSet.has(i));
    const fit = fitOdds(tr, oddsTerms);
    const pred = predictOdds(fit, test.map((i) => peers[i]!), oddsTerms);
    test.forEach((idx, t) => { oddsOof[idx] = pred[t]!; });
  }
  const calibration = Array.from({ length: 10 }, (_, d) => {
    const idx = peers.map((_, i) => i).filter((i) => Math.min(9, Math.floor(oddsOof[i]! * 10)) === d);
    return {
      decile: d, n: idx.length,
      predicted: idx.length ? round(idx.reduce((s, i) => s + oddsOof[i]!, 0) / idx.length, 4) : null,
      observed: idx.length ? round(idx.reduce((s, i) => s + yOdds[i]!, 0) / idx.length, 4) : null,
    };
  });

  // ---------------------------------------------------------- score + bootstrap
  const scoreRows = (vFit: ReturnType<typeof fitValue>, oFit: ReturnType<typeof fitOdds>) => {
    const valPred = predictValue(vFit, rankedPool, valTerms);
    const oddsPred = predictOdds(oFit, rankedPool, oddsTerms);
    return rankedPool.map((p, i) => {
      const value = Math.min(10 ** valPred[i]!, valueCap);
      const odds = oddsPred[i]!;
      return { slug: p.slug, value, odds, implied: Math.max(1, Math.round(value * odds)) };
    });
  };
  const scored = scoreRows(valFit, oddsFit);
  const BOOT = 120;
  const bootRanks = new Map<string, Vec>(rankedPool.map((p) => [p.slug, []]));
  const bootImplied = new Map<string, Vec>(rankedPool.map((p) => [p.slug, []]));
  {
    const rand = rng(20261214);
    for (let b = 0; b < BOOT; b++) {
      const compSample = Array.from({ length: cleanComps.length },
        () => cleanComps[Math.floor(rand() * cleanComps.length)]!);
      const peerSample = Array.from({ length: peers.length },
        () => peers[Math.floor(rand() * peers.length)]!);
      const rows = scoreRows(fitValue(compSample, valTerms),
        fitOdds(peerSample, oddsTerms, oddsFit.beta));
      [...rows].sort((a, z) => z.implied - a.implied)
        .forEach((r, i) => bootRanks.get(r.slug)!.push(i + 1));
      rows.forEach((r) => bootImplied.get(r.slug)!.push(r.implied));
    }
  }

  const bySlug = new Map(rankedPool.map((p) => [p.slug, p]));
  const rows = scored
    .map((s) => {
      const p = bySlug.get(s.slug)!;
      const econ = farmEconomics(p, s.implied);
      const age = ageYears(p, snap.as_of);
      const ranks = bootRanks.get(s.slug)!;
      const impl = bootImplied.get(s.slug)!;
      return {
        slug: p.slug, name: p.name, category: catOf(p), chains: p.chains,
        tvl_usd: p.tvl_usd, change_7d: p.change_7d, listed_at: p.listed_at,
        age_years: age === null ? null : round(age, 2),
        watchlist: watch.has(p.slug),
        tier: watch.has(p.slug) ? 'watchlist' : p.tvl_usd >= snap.floor_usd ? 'off-list' : 'early',
        family_token: fam.get(p.slug) ?? false,
        value_usd: Math.round(s.value), odds: round(s.odds, 4),
        implied_value_usd: s.implied,
        rank_range: [Math.round(quantile(ranks, 0.1)), Math.round(quantile(ranks, 0.9))],
        implied_p25: Math.round(quantile(impl, 0.25)),
        implied_p75: Math.round(quantile(impl, 0.75)),
        verdict: econ.verdict,
        farm: {
          drop: Math.round(econ.drop), gas: round(econ.gas, 2),
          friction: Math.round(econ.friction), carry: Math.round(econ.carry),
          net: Math.round(econ.net), hours: round(econ.hours, 1),
          net_per_hour: round(econ.netPerHour, 1), chain: econ.chain,
        },
        farm_steps: farmSteps(p, s.implied, econ),
      };
    })
    .sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1))
    .map((r, i) => ({ rank: i + 1, ...r }));
  const board: BoardRow[] = rows.map((r) => ({
    slug: r.slug, name: r.name, rank: r.rank,
    implied_value_usd: r.implied_value_usd, farm_steps: r.farm_steps,
  }));

  const neverRanked = [...setAside, ...tokenTrades]
    .sort((a, b) => b.tvl_usd - a.tvl_usd).slice(0, 8)
    .map((p) => ({
      name: p.name, tvl_usd: p.tvl_usd,
      why: hasToken(p) ? 'token already trades' : structuralReason(p)!,
    }));
  const worstFarm = [...rows].sort((a, b) => a.farm.net_per_hour - b.farm.net_per_hour)
    .slice(0, 5).map((r) => ({ name: r.name, net_per_hour: r.farm.net_per_hour }));

  const radar = {
    as_of: snap.as_of, source: snap.source, floor_usd: snap.floor_usd,
    scenario: SCENARIO,
    accounting: {
      total: ps.length, ranked: rows.length,
      ranked_watchlist: rows.filter((r) => r.tier === 'watchlist').length,
      ranked_offlist: rows.filter((r) => r.tier === 'off-list').length,
      ranked_early: rows.filter((r) => r.tier === 'early').length,
      token_trades: tokenTrades.length,
      token_priced: priced.length,
      token_no_cap: tokenTrades.length - priced.length,
      set_aside: setAside.length,
      set_aside_reasons: Object.fromEntries([...reasonCounts.entries()].sort((a, b) => b[1] - a[1])),
      watchlist_total: snap.watchlist.length,
      watchlist_ranked: rows.filter((r) => r.watchlist).length,
    },
    value_model: {
      n_comps: cleanComps.length, n_priced: priced.length, cap_usd: Math.round(valueCap),
      terms: valTests, kept_terms: [...valTerms],
      cv_median_miss: round(prevCv, 2), wf_median_miss: round(prevWf, 2),
      band50: band(0.25, 0.75), band80: band(0.1, 0.9),
      coefficients: {
        intercept: round(valFit.beta[0]!, 4),
        slope_log10_tvl: valTerms.has('tvl') ? round(valFit.beta[1]!, 4) : null,
      },
      category_effects: Object.fromEntries(valFit.spec.levels.map((c, i) => {
        const offset = 1 + (valTerms.has('age') ? 2 : 0) + (valTerms.has('tvl') ? 1 : 0)
          + (valTerms.has('chg') ? 1 : 0) + (valTerms.has('fam') ? 1 : 0)
          + (valTerms.has('chains') ? 1 : 0) + (valTerms.has('placebo') ? 1 : 0);
        return [c, round(valFit.beta[offset + i]!, 4)];
      })),
    },
    odds_model: {
      n_peers: peers.length, base_rate: round(baseRate, 4),
      constant_brier: round(baseRate * (1 - baseRate), 4),
      terms: oddsTests, kept_terms: [...oddsTerms],
      cv_brier: round(brierOf(yOdds, oddsOof), 4),
      cv_auc: round(auc(yOdds, oddsOof), 4),
      wf_brier: round(prevWfBrier, 4),
      calibration,
    },
    farm_summary: {
      farm: rows.filter((r) => r.verdict === 'FARM').length,
      marginal: rows.filter((r) => r.verdict === 'MARGINAL').length,
      skip: rows.filter((r) => r.verdict === 'SKIP').length,
      worst: worstFarm,
    },
    never_ranked: neverRanked,
    integrity: {
      checksum: boardChecksum(board),
      board_total_implied: board.reduce((s, r) => s + r.implied_value_usd, 0),
      rows: board.length,
    },
    size_curve: cleanComps.map((p) => [round(Math.log10(p.tvl_usd), 3), round(Math.log10(p.mcap_usd!), 3)]),
    rows,
  };
  return { board, radar };
}

export function dataScript(radar: unknown): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
