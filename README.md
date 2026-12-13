# Token Radar — 758 accounted, 198 ranked, size-curve value × peer odds (AUC 0.78)

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/zymphotography/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/zymphotography/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for make.fun's **token-radar-01** bounty. It reads the
sealed DefiLlama snapshot, accounts for **every one of the 758 protocols**,
and ranks the **198 that record no token** and are not wrapped, staked,
bridged or exchange products of a token that already trades — including all
40 watchlist protocols and 138 more below the $50M floor. Each ranked
protocol carries a costed, timed farm plan.

Nothing is hardcoded: both models are fitted on the snapshot itself every
time `main.ts` runs, and two runs on the same snapshot produce
byte-identical output.

## The model

```
implied value = median valuation × peer token odds
```

- **Valuation** — Huber-robust ridge regression,
  `log(mcap) ~ log(TVL) + category`, trained on the 128 protocols that
  record a positive market cap. `exp(prediction)` is a *median* valuation
  (the mean is dominated by a few extreme mcap/TVL outliers). Slope ≈ 0.54
  log-log; median valuation ≈ $16.7M at $100M TVL.
- **Peer odds** — L2-penalised logistic regression for "records a token" on
  all 758 protocols: log TVL, log1p(chains), clipped 7-day change,
  **log1p(age since `listed_at`)**, an age-missing flag, and category.
  Age is the strongest single feature. Odds are a peer base-rate, not a
  launch prediction or a date.
- **Accounting** — 758 = 198 ranked + 416 token already trades + 144
  structural/versioned (bridge, liquid staking/restaking, restaked BTC,
  CEX, exchange-branded, wrapped/staked names, version-marker names), with
  the reason counts shown on the dashboard. No silent drops.

## Validation (computed live, out-of-fold)

Ridge strengths are chosen by repeated stratified 5-fold cross-validation
with a fixed seed; the dashboard cover reports the out-of-fold numbers:

| Metric | Value |
| --- | --- |
| Odds AUC (5-fold CV) | **0.775** |
| Odds Brier (CV) | **0.194** (vs 0.248 constant) |
| Valuation median pred/actual ratio (OOF) | **×0.99** |
| Valuation median fold error | 3.5× (intervals shown per protocol) |
| Walk-forward AUC (listed-at time split, n=323) | 0.599 |

The walk-forward split is the honest out-of-time proxy a single snapshot
allows, and it is weaker than CV — newer listings have had less time to
launch. Implied value excludes airdrop share, unlock dilution and farming
cost; it is this entry's claim, not make.fun's.

## Farm plans

Every ranked row gets a six-step plan differentiated by category and
chains: wallet/chain setup with a gas budget, a test tranche, a core
position in two tranches (sized by implied value), a weekly cadence for
6–10 weeks, eligibility hygiene, and an exit rule tied to the protocol's
snapshot TVL. Costs and time are stated per step and summarised in the
board's last column.

## Dashboard

Dark terminal theme, no framework, no network: cover with the accounting
and CV metrics, a sortable/filterable board (search, category, chain,
minimum odds, watchlist-only, category chips), a detail view per protocol
(valuation interval, peer base-rate, farm steps, why-this-rank), and a
methodology section with the size-curve scatter, odds calibration by
decile, coefficients and caveats. Views are shareable via URL parameters,
e.g. `?detail=veda`, `?cat=Dexs&odds=0.3&sort=odds`.

## Run

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
# writes out/board.json, out/data.js, out/dashboard/, out/screenshots/, out/dossier.json
```

In the grader, `main.ts` reads `/input/snapshot.json` and writes `/output`
by default. Node 22, standard library only, no install step.

## Layout

- `main.ts` — entry point; writes the board, data, dashboard, screenshots,
  and the dossier last via the vendored library.
- `lib/model.ts` — classification/accounting, Huber valuation, logistic
  odds, deterministic CV, farm-plan generation.
- `dashboard/` — `index.html` + `app.css` + `app.js` (flat, <64 KB total,
  reads `../data.js`).
- `screenshots/` — board, detail and filtered views (1440×1000 PNG).
- `vendor/makefun-board.ts` — make.fun's dossier library, copied verbatim
  from the starter kit as required.

## License

MIT — see [LICENSE](LICENSE).
