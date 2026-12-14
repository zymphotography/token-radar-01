# Token Radar v6 — 758 Protocols. Zero Silent Omissions. Odds Brier 0.142 / AUC 0.871, 40/40 watchlist, six-category accounting, live farm repricing

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/zymphotography/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/zymphotography/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for make.fun's **token-radar-01** bounty. It reads the
sealed DefiLlama snapshot, accounts for **every one of the 758 protocols**
(198 ranked + 416 token already trades + 144 set aside), covers all 40
watchlist protocols, and ranks the pre-token ones by implied value with a
costed farm plan and a wage-bar verdict on every row.

```
implied value = value if it launches x launch odds
```

- **Value** — Huber-robust size curve, log10(mcap) on log10(TVL) and 7-day
  growth, fitted on 88 clean priced comps (structural products and
  mcap/TVL over 10 excluded), capped at the clean comps' 90th-percentile
  market cap. Walk-forward median miss x1.95; printed P25-P75 / P10-P90
  bands measure 51% / 82% against real caps.
- **Odds** — L2 logistic regression on the 518 peers that could rank or
  already record a token: years tracked with no token recorded, log10 TVL,
  7-day growth, whether a same-family protocol already records a token,
  and category. 10-fold Brier 0.142, AUC 0.871, base rate 60%.
  **mcap, gecko_id and symbol are never odds features** — mcap presence is
  a deterministic subset of the label and would leak.
- **Term survival** — every candidate term in both models had to improve
  two held-out tests (cross-validation and a listed_at walk-forward) to
  stay in. The tables, including a rejected slug-length placebo in each
  model, are computed at run time and printed on the cover.
- **Farm economics** — $7,500 for 12 weeks, 5% drop pool shared pro-rata
  over farming TVL, gas and entry friction charged, deposit carry at
  5.25%/yr, verdict against an $85/hour wage bar: 20 FARM, 82 MARGINAL,
  96 SKIP. Ranking high is not the same as worth farming.
- **Uncertainty** — rank ranges and implied P25-P75 from 120 bootstrap
  refits of both models. The dashboard recomputes the board checksum
  in-page; the integrity strip proves screenshot and code agree.

Nothing is hardcoded: both models are fitted on the snapshot itself every
time `main.ts` runs, and two runs produce byte-identical output.

## Run

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
# writes out/board.json, out/data.js, out/dashboard/, out/screenshots/, out/dossier.json
```

Node 22, standard library only, no install step.

## Layout

- `main.ts` — entry point; writes board, data, dashboard, screenshots, dossier.
- `lib/model.ts` — accounting, both models with held-out term tests,
  bootstrap ranges, farm economics and plans.
- `dashboard/` — cover with three headline numbers (758 / 0.142 / 0.871) and a 40/40 coverage bar;
  farm and evidence views carry no repeated KPI strip. Source is organised 01-08 (integrity,
  accounting, value, odds, bootstrap, farm economics, verdicts, UI); under 64 KB, no network.
  Value walk-forward miss x1.95 is stated in the cover small print, not headlined.
- `screenshots/` — cover board (completeness), Farm Engine (actionability), Evidence Lab (validation).
- `vendor/makefun-board.ts` — make.fun's dossier library, copied verbatim
  from the starter kit as required.

## License

MIT — see [LICENSE](LICENSE).
