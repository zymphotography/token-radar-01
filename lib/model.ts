// Token Radar model: everything is computed live from the sealed snapshot.
// No hardcoded protocol list, no external data, Node standard library only.
//
// Accounting: every protocol in the snapshot lands in exactly one bucket:
//   ranked            records no token and is not a wrapped/staked/bridged/CEX
//                     product or a versioned re-listing -> scored and ranked
//   token_trades      already records a token (gecko_id or symbol present)
//   structural        records no token but is a wrapped/staked/bridge/CEX
//                     product, an exchange-branded product, or a version
//                     marker name (V2 / 2.0 ...) of something that trades
//
// Value model (two peer models fitted on the snapshot itself):
//   valuation  Huber-robust ridge regression, log(mcap) ~ log(TVL) + category,
//              trained on protocols that record a positive market cap.
//              exp(prediction) is a median valuation (no smearing factor:
//              the mean is dominated by a few extreme mcap/TVL outliers).
//   odds       L2-penalised logistic regression, has_token ~ log TVL +
//              log1p(chains) + clipped 7d change + log1p(age since
//              listed_at) + age-missing flag + category, trained on all
//              protocols. It is a peer base-rate, not a launch prediction.
//   implied    median valuation x peer odds, in whole dollars.
// Ridge strengths are picked by repeated stratified 5-fold cross-validation
// with a fixed seed; the out-of-fold AUC / Brier / median ratio reported on
// the dashboard come from that same CV, computed at run time.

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
  // Deterministic order regardless of input order.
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

/** Why a tokenless protocol is set aside, or null when it is rankable. */
export function structuralReason(p: Protocol): string | null {
  if (p.category && STRUCTURAL_CATEGORIES.has(p.category)) {
    return `structural category (${p.category}): a wrapped, staked, bridged or exchange product of a token that already trades`;
  }
  if (EXCHANGE_PREFIX.test(p.name)) return 'exchange-branded product of a token that already trades';
  if (WRAPPED_WORD.test(p.name)) return 'name marks it as a wrapped/staked product of a token that already trades';
  if (VERSION_SUFFIX.test(p.name)) return 'versioned re-listing (name ends in a version marker); the earlier version carries the record';
  return null;
}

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

/** Weighted ridge: penalty per coefficient (0 = unpenalised). */
function fitRidge(X: Mat, y: Vec, pen: Vec, w?: Vec): Vec {
  const k = X[0]!.length;
  const A: Mat = Array.from({ length: k }, () => new Array(k).fill(0));
  const b: Vec = new Array(k).fill(0);
  for (let i = 0; i < X.length; i++) {
    const wi = w ? w[i]! : 1;
    for (let a = 0; a < k; a++) {
      if (X[i]![a] === 0) continue;
      b[a]! += wi * X[i]![a]! * y[i]!;
      for (let c = a; c < k; c++) A[a]![c]! += wi * X[i]![a]! * X[i]![c]!;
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
  for (let it = 0; it < 100; it++) {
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
function fitLogistic(X: Mat, y: Vec, lambda: number): Vec {
  const k = X[0]!.length;
  const pen = X[0]!.map((_, i) => (i === 0 ? 0 : lambda));
  let beta: Vec = new Array(k).fill(0);
  for (let it = 0; it < 60; it++) {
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
    if (delta < 1e-10) break;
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
/** Stratified folds: shuffle within each label class with a fixed seed. */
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

// ------------------------------------------------------------ features
const catOf = (p: Protocol): string => p.category ?? 'Unknown';
function catLevels(rows: Protocol[], minCount: number): string[] {
  const cnt = new Map<string, number>();
  for (const p of rows) cnt.set(catOf(p), (cnt.get(catOf(p)) ?? 0) + 1);
  return [...cnt.entries()].filter(([, n]) => n >= minCount).map(([c]) => c).sort();
}
const LOG_TVL_CENTER = Math.log(1e8);
function valuationDesign(rows: Protocol[], levels: string[]): Mat {
  return rows.map((p) => [
    1, Math.log(Math.max(p.tvl_usd, 1)) - LOG_TVL_CENTER,
    ...levels.map((lev) => (catOf(p) === lev ? 1 : 0)),
  ]);
}
function ageDays(p: Protocol, asOf: string): number | null {
  if (!p.listed_at) return null;
  const d = (Date.parse(asOf) - Date.parse(p.listed_at)) / 86_400_000;
  return Number.isFinite(d) ? Math.max(d, 0) : null;
}
/** Continuous odds features; age median is filled from the training rows. */
function oddsCont(rows: Protocol[], asOf: string, ageMedian: number): Mat {
  return rows.map((p) => {
    const age = ageDays(p, asOf);
    return [
      Math.log(Math.max(p.tvl_usd, 1)),
      Math.log1p(p.chains.length),
      (p.change_7d === null ? 0 : Math.max(-50, Math.min(50, p.change_7d))) / 10,
      age === null ? ageMedian : Math.log1p(age),
      age === null ? 1 : 0,
    ];
  });
}
function oddsDesign(rows: Protocol[], levels: string[], asOf: string,
  mu: Vec, sd: Vec, ageMedian: number): Mat {
  const cont = oddsCont(rows, asOf, ageMedian);
  return rows.map((p, i) => [
    1,
    ...cont[i]!.map((v, j) => (v - mu[j]!) / sd[j]!),
    ...levels.map((lev) => (catOf(p) === lev ? 1 : 0)),
  ]);
}
function oddsPrep(train: Protocol[], asOf: string) {
  const ages = train.map((p) => ageDays(p, asOf)).filter((v): v is number => v !== null)
    .map((v) => Math.log1p(v));
  const ageMedian = median(ages);
  const cont = oddsCont(train, asOf, ageMedian);
  const mu = cont[0]!.map((_, j) => cont.reduce((s, r) => s + r[j]!, 0) / cont.length);
  const sd = cont[0]!.map((_, j) =>
    Math.sqrt(cont.reduce((s, r) => s + (r[j]! - mu[j]!) ** 2, 0) / cont.length) || 1);
  return { levels: catLevels(train, 10), mu, sd, ageMedian };
}

// ------------------------------------------------------------ farm plans
const money = (v: number): string =>
  v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M`
    : v >= 1e3 ? `$${(v / 1e3).toFixed(0)}k` : `$${Math.round(v)}`;
const GAS: Record<string, string> = {
  Ethereum: '$3-$25 per transaction at normal gas (batch actions, avoid congestion)',
  Bitcoin: '$1-$10 per transaction', Solana: 'under $0.05 per transaction',
  Base: 'under $0.10 per transaction', Arbitrum: 'under $0.20 per transaction',
  Optimism: 'under $0.10 per transaction', Polygon: 'under $0.05 per transaction',
  BSC: 'under $0.10 per transaction', Avalanche: 'under $0.10 per transaction',
};
const CORE_ACTION: Record<string, string> = {
  'Dexs': 'provide liquidity in a core pool (stable/stable or blue-chip pair) and make a few genuine swaps each week; LP share-days are the usual eligibility unit',
  'Lending': 'supply a blue-chip asset, borrow a small amount against it and repay in full at least twice; both sides of the book usually count',
  'Uncollateralized Lending': 'supply to the lending pool and, if eligible, take and fully repay one small loan; repayment history is the signal',
  'CDP': 'mint the stablecoin against collateral at a conservative ratio (keep liquidation buffer above 50%) and hold part of it in the protocol',
  'CDP Manager': 'open a managed vault position, let it rebalance for several weeks, and add once after the first rebalance',
  'Yield': 'deposit into a flagship vault and stay through at least one full reward epoch; top up once rather than churn in and out',
  'Yield Aggregator': 'deposit into the main aggregator vault and keep it there through a full epoch; compounding history beats one-day size',
  'Basis Trading': 'hold the delta-neutral position (long spot asset plus the protocol leg) continuously; carry accrues by days held',
  'Derivatives': 'trade small, real size on both sides over several weeks and keep margin in the account; volume plus open-interest days count',
  'Interest Rate Derivatives': 'take a small fixed-rate position and hold it to maturity rather than closing early',
  'Options': 'buy or sell one small option and hold it to expiry; completed expiries are the cleanest record',
  'RWA': 'complete any identity check the product requires, then hold the tokenised asset in the protocol account for a full distribution cycle',
  'Risk Curators': 'allocate to a curated vault and stay through a full epoch; curators reward sticky allocation, not one-day deposits',
  'Onchain Capital Allocator': 'deposit into the allocator vault and let it route capital for several weeks; add in two tranches a week apart',
  'Liquidity Manager': 'deposit into a managed liquidity position and leave it through at least one range rebalance',
  'Leveraged Farming': 'run a low-leverage farm (stay well under the liquidation line) for several weeks and harvest once',
  'Farm': 'stake in the main farm pool and harvest on a weekly cadence instead of daily compounding',
  'Restaking': 'restake through the protocol and delegate to an operator; keep the position through a full unbonding-length window',
  'Collateral Markets': 'post collateral and take one small, fully repaid position so both sides of your history exist',
  'Prediction Market': 'place several small, genuine predictions across different markets and let them settle; settled positions count, cancelled ones do not',
  'Chain': 'bridge a working balance in, use two or three native apps weekly, and keep a balance on-chain; native activity is the record',
  'Payments': 'make several real payments through the network across different weeks, not one burst on a single day',
  'Insurance': 'buy one small cover policy and hold it to expiry; completed policy terms are the record',
  'Governance Incentives': 'delegate or vote in at least two governance rounds and keep the qualifying position between votes',
  'Crypto Card Issuer': 'complete card onboarding and make a few ordinary purchases across two statement cycles',
  'Indexes': 'hold the index token in your own wallet for several weeks and add once; holding duration is the signal',
  'Dual-Token Stablecoin': 'hold both legs of the pair in the protocol and rebalance once; one-sided holding usually earns nothing',
  'Stablecoin Wrapper': 'wrap a working amount, hold the wrapped balance in-protocol for a full epoch, then unwrap a part only',
  'Staking Pool': 'stake through the pool and keep the receipt token for a full epoch; do not sell the receipt on a secondary market',
  'CeDeFi': 'complete account verification, fund the account, and use the on-chain leg at least twice across different weeks',
  'Cross Chain Bridge': 'bridge a working amount in both directions across different weeks; round trips on separate days beat one large hop',
  'Anchor BTC': 'mint the wrapped asset with a small amount first, hold it in-protocol, and redeem part of it to prove the full loop',
  'Decentralized BTC': 'mint with a small amount, hold in-protocol through an epoch, and redeem part to complete the loop',
  'OTC Marketplace': 'complete one small genuine trade end to end and keep the settlement record',
};
function farmPlan(p: Protocol, odds: number, implied: number): { steps: string[]; cost: string; time: string } {
  const chain = p.chains[0] ?? 'its home chain';
  const gas = GAS[chain] ?? 'usually under $1 per transaction on this chain';
  const alt = p.chains.length > 1 ? ` (also live on ${p.chains.slice(1, 4).join(', ')}${p.chains.length > 4 ? ` and ${p.chains.length - 4} more` : ''}; use the cheapest chain you already hold funds on)` : '';
  // Ticket size scales with implied value: a test tranche, then a core tranche.
  const core = implied >= 20e6 ? 5000 : implied >= 5e6 ? 2500 : implied >= 1e6 ? 1000 : 500;
  const test = Math.max(50, Math.round(core / 10));
  const weeks = odds >= 0.6 ? 6 : odds >= 0.4 ? 8 : 10;
  const action = CORE_ACTION[catOf(p)] ??
    'use the core product with a real position and repeat the main action weekly; sustained genuine use is the eligibility record';
  const steps = [
    `Set up: use a fresh wallet you control, fund it on ${chain}${alt}. Budget ${gas}; keep a small native-token buffer for fees. Cost so far: fees only, about 15 minutes.`,
    `Test tranche: put $${test} through the full loop first (${action.split(';')[0]}). Confirm deposits, withdrawals and receipts work before sizing up. About 30 minutes, plus ${gas}.`,
    `Core position: add $${core.toLocaleString('en-US')} in two tranches a week apart and ${action}. Two tranches build a time-weighted record instead of a one-day spike.`,
    `Cadence: stay in for ${weeks} weeks minimum, act once a week (small top-up, harvest or genuine use), and screenshot balances monthly. Time: about 10 minutes a week; fees ${gas} per action.`,
    `Eligibility hygiene: keep the same wallet, avoid wash volume and Sybil patterns, join the official Discord/forum and complete any points or quests page the protocol itself publishes. About 20 minutes once.`,
    `Exit rule: if TVL falls more than 40% from ${money(p.tvl_usd)} or the product pauses withdrawals, unwind the core position in two steps and keep the test tranche as your record. Review monthly, 10 minutes.`,
  ];
  return { steps, cost: `$${test} test + $${core.toLocaleString('en-US')} core + fees`, time: `${weeks} weeks, ~10 min/week` };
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

const round = (v: number, d: number): number => Math.round(v * 10 ** d) / 10 ** d;

export function buildRadar(snap: Snapshot) {
  const ps = snap.protocols;
  const watch = new Set(snap.watchlist);
  const rankedPool = ps.filter((p) => !hasToken(p) && structuralReason(p) === null);
  const structural = ps.filter((p) => !hasToken(p) && structuralReason(p) !== null);
  const tokenTrades = ps.filter(hasToken);
  const reasonCounts = new Map<string, number>();
  for (const p of structural) {
    const key = p.category && STRUCTURAL_CATEGORIES.has(p.category)
      ? `structural category: ${p.category}`
      : EXCHANGE_PREFIX.test(p.name) ? 'exchange-branded name'
        : WRAPPED_WORD.test(p.name) ? 'wrapped/staked in name' : 'version-marker name';
    reasonCounts.set(key, (reasonCounts.get(key) ?? 0) + 1);
  }

  // ---- valuation model + CV (lambda picked by OOF RMSE on log mcap)
  const trainVal = ps.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0);
  const yVal = trainVal.map((p) => Math.log(p.mcap_usd!));
  const quartiles = [0.25, 0.5, 0.75].map((q) => [...yVal].sort((a, b) => a - b)[Math.floor(q * yVal.length)]!);
  const valLabels = yVal.map((v) => quartiles.filter((q) => v > q).length);
  const valLambdas = [0.1, 1, 3, 10, 30, 100, 300];
  let bestVal = { lambda: 100, rmse: Infinity, oof: new Array(trainVal.length).fill(0) };
  for (const lambda of valLambdas) {
    const oofSum = new Array(trainVal.length).fill(0);
    for (let rep = 0; rep < 4; rep++) {
      const oof = new Array(trainVal.length).fill(0);
      for (const test of stratifiedFolds(valLabels, 5, 42 + rep)) {
        const testSet = new Set(test);
        const tr = trainVal.filter((_, i) => !testSet.has(i));
        const levels = catLevels(tr, 4);
        const pen = [0, 0, ...levels.map(() => lambda)];
        const { beta } = fitHuber(valuationDesign(tr, levels), tr.map((p) => Math.log(p.mcap_usd!)), pen);
        const Xte = valuationDesign(test.map((i) => trainVal[i]!), levels);
        test.forEach((idx, t) => { oof[idx] = dot(Xte[t]!, beta); });
      }
      oof.forEach((v, i) => { oofSum[i] += v / 4; });
    }
    const rmse = Math.sqrt(oofSum.reduce((s, v, i) => s + (v - yVal[i]!) ** 2, 0) / yVal.length);
    if (rmse < bestVal.rmse) bestVal = { lambda, rmse, oof: oofSum };
  }
  const valLevels = catLevels(trainVal, 4);
  const valFit = fitHuber(valuationDesign(trainVal, valLevels), yVal,
    [0, 0, ...valLevels.map(() => bestVal.lambda)]);
  const valOof = bestVal.oof;
  const ratios = valOof.map((v, i) => Math.exp(v) / trainVal[i]!.mcap_usd!);
  const foldErr = ratios.map((r) => Math.max(r, 1 / r));
  const valMetrics = {
    n_train: trainVal.length, lambda: bestVal.lambda,
    intercept_usd_at_100m_tvl: Math.round(Math.exp(valFit.beta[0]!)),
    slope_log_tvl: round(valFit.beta[1]!, 4),
    residual_scale_log: round(valFit.scale, 4),
    cv_rmse_log: round(bestVal.rmse, 4),
    cv_median_ratio: round(median(ratios), 4),
    cv_median_fold_error: round(median(foldErr), 3),
    cv_within_2x: round(foldErr.filter((v) => v <= 2).length / foldErr.length, 4),
    category_effects: Object.fromEntries(valLevels.map((c, i) => [c, round(valFit.beta[2 + i]!, 4)])),
  };

  // ---- odds model + CV (lambda picked by OOF Brier)
  const yOdds = ps.map((p) => (hasToken(p) ? 1 : 0));
  const oddsLambdas = [0.01, 0.1, 1, 10, 100];
  let bestOdds = { lambda: 1, brier: Infinity, oof: new Array(ps.length).fill(0) };
  for (const lambda of oddsLambdas) {
    const oofSum = new Array(ps.length).fill(0);
    for (let rep = 0; rep < 4; rep++) {
      const oof = new Array(ps.length).fill(0);
      for (const test of stratifiedFolds(yOdds, 5, 42 + rep)) {
        const testSet = new Set(test);
        const tr = ps.filter((_, i) => !testSet.has(i));
        const prep = oddsPrep(tr, snap.as_of);
        const beta = fitLogistic(
          oddsDesign(tr, prep.levels, snap.as_of, prep.mu, prep.sd, prep.ageMedian),
          tr.map((p) => (hasToken(p) ? 1 : 0)), lambda);
        const Xte = oddsDesign(test.map((i) => ps[i]!), prep.levels, snap.as_of, prep.mu, prep.sd, prep.ageMedian);
        test.forEach((idx, t) => { oof[idx] = sigmoid(dot(Xte[t]!, beta)); });
      }
      oof.forEach((v, i) => { oofSum[i] += v / 4; });
    }
    const brier = oofSum.reduce((s, v, i) => s + (v - yOdds[i]!) ** 2, 0) / ps.length;
    if (brier < bestOdds.brier) bestOdds = { lambda, brier, oof: oofSum };
  }
  const prep = oddsPrep(ps, snap.as_of);
  const oddsBeta = fitLogistic(
    oddsDesign(ps, prep.levels, snap.as_of, prep.mu, prep.sd, prep.ageMedian), yOdds, bestOdds.lambda);
  const baseRate = yOdds.reduce((a, b) => a + b, 0) / ps.length;
  const calibration = Array.from({ length: 10 }, (_, d) => {
    const idx = ps.map((_, i) => i).filter((i) => Math.min(9, Math.floor(bestOdds.oof[i]! * 10)) === d);
    return {
      decile: d, n: idx.length,
      predicted: idx.length ? round(idx.reduce((s, i) => s + bestOdds.oof[i]!, 0) / idx.length, 4) : null,
      observed: idx.length ? round(idx.reduce((s, i) => s + yOdds[i]!, 0) / idx.length, 4) : null,
    };
  });
  // Walk-forward proxy: train on protocols listed before the median listed_at,
  // test on those listed after. One snapshot has no true time series; this is
  // the honest out-of-time check available, and it is reported as a proxy.
  const dated = ps.filter((p) => p.listed_at);
  const cut = [...dated].sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1))[Math.floor(dated.length / 2)]!.listed_at!;
  const wfTrain = dated.filter((p) => p.listed_at! < cut);
  const wfTest = dated.filter((p) => p.listed_at! >= cut);
  const wfPrep = oddsPrep(wfTrain, snap.as_of);
  const wfBeta = fitLogistic(
    oddsDesign(wfTrain, wfPrep.levels, snap.as_of, wfPrep.mu, wfPrep.sd, wfPrep.ageMedian),
    wfTrain.map((p) => (hasToken(p) ? 1 : 0)), bestOdds.lambda);
  const wfX = oddsDesign(wfTest, wfPrep.levels, snap.as_of, wfPrep.mu, wfPrep.sd, wfPrep.ageMedian);
  const wfPred = wfTest.map((_, i) => sigmoid(dot(wfX[i]!, wfBeta)));
  const wfY = wfTest.map((p) => (hasToken(p) ? 1 : 0));
  const oddsMetrics = {
    n_train: ps.length, lambda: bestOdds.lambda,
    base_rate: round(baseRate, 4),
    constant_brier: round(baseRate * (1 - baseRate), 4),
    cv_auc: round(auc(yOdds, bestOdds.oof), 4),
    cv_brier: round(bestOdds.brier, 4),
    wf_cut_listed_at: cut, wf_n_train: wfTrain.length, wf_n_test: wfTest.length,
    wf_auc: round(auc(wfY, wfPred), 4),
    wf_brier: round(wfPred.reduce((s, v, i) => s + (v - wfY[i]!) ** 2, 0) / wfY.length, 4),
    coefficients: {
      intercept: round(oddsBeta[0]!, 4), log_tvl: round(oddsBeta[1]!, 4),
      log1p_chains: round(oddsBeta[2]!, 4), change_7d_clipped: round(oddsBeta[3]!, 4),
      log1p_age_days: round(oddsBeta[4]!, 4), age_missing: round(oddsBeta[5]!, 4),
    },
    category_effects: Object.fromEntries(prep.levels.map((c, i) => [c, round(oddsBeta[6 + i]!, 4)])),
    calibration,
  };

  // ---- peer stats per category (for detail views)
  const peers = new Map<string, { n: number; token_rate: number; n_mcap: number; median_mcap_tvl: number | null }>();
  for (const c of [...new Set(ps.map(catOf))].sort()) {
    const rows = ps.filter((p) => catOf(p) === c);
    const mc = rows.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0);
    peers.set(c, {
      n: rows.length,
      token_rate: round(rows.filter(hasToken).length / rows.length, 4),
      n_mcap: mc.length,
      median_mcap_tvl: mc.length ? round(median(mc.map((p) => p.mcap_usd! / p.tvl_usd)), 4) : null,
    });
  }

  // ---- score the ranked pool
  const valX = valuationDesign(rankedPool, valLevels);
  const oddsX = oddsDesign(rankedPool, prep.levels, snap.as_of, prep.mu, prep.sd, prep.ageMedian);
  const scored = rankedPool.map((p, i) => {
    const logVal = dot(valX[i]!, valFit.beta);
    const valuation = Math.exp(logVal);
    const odds = sigmoid(dot(oddsX[i]!, oddsBeta));
    const implied = Math.max(1, Math.round(valuation * odds));
    const age = ageDays(p, snap.as_of);
    const plan = farmPlan(p, odds, implied);
    return {
      slug: p.slug, name: p.name, category: catOf(p), chains: p.chains,
      tvl_usd: p.tvl_usd, change_7d: p.change_7d, listed_at: p.listed_at,
      age_days: age, watchlist: watch.has(p.slug),
      valuation_usd: Math.round(valuation),
      valuation_pi80_usd: [
        Math.round(Math.exp(logVal - 1.2816 * valFit.scale)),
        Math.round(Math.exp(logVal + 1.2816 * valFit.scale)),
      ],
      odds: round(odds, 4), implied_value_usd: implied,
      farm_cost: plan.cost, farm_time: plan.time, farm_steps: plan.steps,
    };
  }).sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1));
  const rows = scored.map((r, i) => ({ rank: i + 1, ...r }));
  const board: BoardRow[] = rows.map((r) => ({
    slug: r.slug, name: r.name, rank: r.rank,
    implied_value_usd: r.implied_value_usd, farm_steps: r.farm_steps,
  }));

  const radar = {
    as_of: snap.as_of, source: snap.source, floor_usd: snap.floor_usd,
    accounting: {
      total: ps.length, ranked: rows.length,
      token_trades: tokenTrades.length, structural: structural.length,
      watchlist_total: snap.watchlist.length,
      watchlist_ranked: rows.filter((r) => r.watchlist).length,
      ranked_below_floor: rows.filter((r) => r.tvl_usd < snap.floor_usd).length,
      structural_reasons: Object.fromEntries([...reasonCounts.entries()].sort((a, b) => b[1] - a[1])),
    },
    valuation: valMetrics, odds_model: oddsMetrics,
    peers: Object.fromEntries(peers),
    // Size-curve training points for the methodology chart (log10 TVL, log10 mcap).
    size_curve: trainVal.map((p) => [round(Math.log10(p.tvl_usd), 3), round(Math.log10(p.mcap_usd!), 3)]),
    rows,
  };
  return { board, radar };
}

export function dataScript(radar: unknown): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
