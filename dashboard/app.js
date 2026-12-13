/* Token Radar dashboard. Renders window.RADAR (data.js, written by main.ts
   from the sealed snapshot): cover metrics, the ranked board with sorting
   and filters, a detail view per protocol with its costed farm plan, and
   the methodology with cross-validation evidence. No network, no framework. */
(function () {
  'use strict';
  var R = window.RADAR;
  var app = document.getElementById('app');
  if (!R) { app.innerHTML = '<div class="wrap"><p class="empty">data.js missing: run main.ts first.</p></div>'; return; }

  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var money = function (v) {
    if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e3) return '$' + (v / 1e3).toFixed(0) + 'k';
    return '$' + Math.round(v);
  };
  var pct = function (v, d) { return (v * 100).toFixed(d == null ? 0 : d) + '%'; };
  var A = R.accounting, V = R.valuation, O = R.odds_model;

  /* ---------------- state (URL params seed it, for shareable views) ------- */
  var params = new URLSearchParams(location.search);
  var state = {
    q: params.get('q') || '',
    cat: params.get('cat') || '',
    chain: params.get('chain') || '',
    minOdds: parseFloat(params.get('odds') || '0') || 0,
    wlOnly: params.get('wl') === '1',
    sortKey: params.get('sort') || 'rank',
    sortDir: 1,
    selected: params.get('detail') || ''
  };

  var cats = {}, chains = {};
  R.rows.forEach(function (r) {
    cats[r.category] = (cats[r.category] || 0) + 1;
    r.chains.forEach(function (c) { chains[c] = (chains[c] || 0) + 1; });
  });
  var catList = Object.keys(cats).sort(function (a, b) { return cats[b] - cats[a] || (a < b ? -1 : 1); });
  var chainList = Object.keys(chains).sort(function (a, b) { return chains[b] - chains[a] || (a < b ? -1 : 1); });

  function filtered() {
    var q = state.q.trim().toLowerCase();
    return R.rows.filter(function (r) {
      if (state.wlOnly && !r.watchlist) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (r.odds < state.minOdds) return false;
      if (q && (r.name + ' ' + r.slug + ' ' + r.category + ' ' + r.chains.join(' ')).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }
  var SORTS = {
    rank: function (r) { return r.rank; },
    name: function (r) { return r.name.toLowerCase(); },
    tvl: function (r) { return -r.tvl_usd; },
    change: function (r) { return -(r.change_7d == null ? -999 : r.change_7d); },
    age: function (r) { return -(r.age_days == null ? -1 : r.age_days); },
    valuation: function (r) { return -r.valuation_usd; },
    odds: function (r) { return -r.odds; },
    implied: function (r) { return -r.implied_value_usd; }
  };
  function sorted(rows) {
    var key = SORTS[state.sortKey] ? state.sortKey : 'rank';
    return rows.slice().sort(function (a, b) {
      var x = SORTS[key](a), y = SORTS[key](b);
      if (x < y) return -state.sortDir;
      if (x > y) return state.sortDir;
      return a.rank - b.rank;
    });
  }

  /* ---------------- cover ------------------------------------------------- */
  function cover() {
    var reasons = Object.keys(A.structural_reasons).map(function (k) {
      return esc(k) + ' ' + A.structural_reasons[k];
    }).join(' · ');
    return '<header class="cover">' +
      '<div class="eyebrow">Token Radar <span class="sep">/</span> token-radar-01 <span class="sep">/</span> snapshot ' + esc(R.as_of) + ' <span class="sep">/</span> DefiLlama sealed input</div>' +
      '<h1>' + A.total + ' accounted, <span class="hl">' + A.ranked + ' ranked</span>: size-curve value <span class="hl2">× peer odds</span></h1>' +
      '<p class="lede">Every protocol in the snapshot is accounted for below. The board ranks the <b>' + A.ranked +
      ' protocols that record no token</b> and are not wrapped, staked, bridged or exchange products of one that trades — ' +
      'including all <b>' + A.watchlist_total + ' watchlist</b> protocols and ' + A.ranked_below_floor +
      ' more below the ' + money(R.floor_usd) + ' floor. Nothing is hardcoded: both models are fitted on the snapshot itself when main.ts runs.</p>' +
      '<p class="formula">implied value = <b>median valuation</b> [Huber log(mcap) ~ log(TVL) + category, n=' + V.n_train + '] × ' +
      '<span class="o">peer token odds</span> [logistic on ' + O.n_train + ' protocols: size, chains, 7d change, age since listed, category]</p>' +
      '<div class="metrics">' +
        metric(A.total, 'protocols accounted', 'every slug classified', '') +
        metric(A.ranked, 'ranked pre-token', 'watchlist ' + A.watchlist_ranked + '/' + A.watchlist_total + ' covered', '') +
        metric(O.cv_auc.toFixed(3), 'odds AUC (5-fold CV)', 'base rate ' + pct(O.base_rate) + ' have a token', 'amb') +
        metric(O.cv_brier.toFixed(3), 'odds Brier (CV)', 'vs ' + O.constant_brier.toFixed(3) + ' constant', 'amb') +
        metric('×' + V.cv_median_ratio.toFixed(2), 'valuation median ratio', 'OOF pred/actual, n=' + V.n_train, 'cyn') +
        metric(O.wf_auc.toFixed(3), 'walk-forward AUC', 'listed-at time split, n=' + O.wf_n_test, 'cyn') +
      '</div>' +
      '<div class="account"><span><span class="n">' + A.total + '</span> total</span><span class="dim">=</span>' +
      '<span><span class="n">' + A.ranked + '</span> ranked (no token recorded)</span><span class="dim">+</span>' +
      '<span><span class="a">' + A.token_trades + '</span> token already trades</span><span class="dim">+</span>' +
      '<span><span class="c">' + A.structural + '</span> structural / versioned</span>' +
      '<span class="dim">(' + reasons + ')</span></div>' +
      '</header>';
  }
  function metric(v, k, s, cls) {
    return '<div class="metric ' + cls + '"><div class="v">' + v + '</div><div class="k">' + k + '</div><div class="s">' + s + '</div></div>';
  }

  /* ---------------- controls ---------------------------------------------- */
  function controls() {
    var opts = function (list, counts, all, cur) {
      return '<option value="">' + all + '</option>' + list.map(function (c) {
        return '<option value="' + esc(c) + '"' + (c === cur ? ' selected' : '') + '>' + esc(c) + ' (' + counts[c] + ')</option>';
      }).join('');
    };
    var chips = catList.slice(0, 8).map(function (c) {
      return '<button type="button" class="chip' + (state.cat === c ? ' on' : '') + '" data-chip="' + esc(c) + '">' + esc(c) + ' ' + cats[c] + '</button>';
    }).join('');
    return '<section class="controls" aria-label="Board filters"><div class="row">' +
      '<div class="field grow"><label for="q">Search name, slug, category, chain</label>' +
      '<input id="q" type="search" placeholder="e.g. veda, lending, solana…" value="' + esc(state.q) + '"></div>' +
      '<div class="field"><label for="cat">Category</label><select id="cat">' + opts(catList, cats, 'All categories', state.cat) + '</select></div>' +
      '<div class="field"><label for="chain">Chain</label><select id="chain">' + opts(chainList, chains, 'All chains', state.chain) + '</select></div>' +
      '<div class="field"><label for="odds">Min peer odds</label><select id="odds">' +
        [0, 0.3, 0.5, 0.7].map(function (v) {
          return '<option value="' + v + '"' + (state.minOdds === v ? ' selected' : '') + '>' + (v === 0 ? 'Any' : '≥ ' + pct(v)) + '</option>';
        }).join('') + '</select></div>' +
      '<label class="toggle"><input id="wl" type="checkbox"' + (state.wlOnly ? ' checked' : '') + '> Watchlist only (' + A.watchlist_total + ')</label>' +
      '<button type="button" class="btn" id="reset">Reset</button>' +
      '</div><div class="chips">' + chips + '</div></section>';
  }

  /* ---------------- board -------------------------------------------------- */
  var COLS = [
    ['rank', '#', 'l'], ['name', 'Protocol', 'l'], [null, 'Category', 'l'],
    ['tvl', 'TVL'], ['change', '7d'], ['age', 'Age'], [null, 'Chains', 'l'],
    ['valuation', 'Valuation (median)'], ['odds', 'Peer odds'], ['implied', 'Implied value'],
    [null, 'Farm: cost · time', 'l']
  ];
  function ageText(r) {
    if (r.age_days == null) return '<span class="flat">n/a</span>';
    return r.age_days >= 365 ? (r.age_days / 365).toFixed(1) + 'y' : r.age_days + 'd';
  }
  function changeText(r) {
    if (r.change_7d == null) return '<span class="flat">—</span>';
    var cls = r.change_7d > 0.05 ? 'pos' : r.change_7d < -0.05 ? 'neg' : 'flat';
    return '<span class="' + cls + '">' + (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(1) + '%</span>';
  }
  function board(rows) {
    var head = COLS.map(function (c) {
      var arr = c[0] && state.sortKey === c[0] ? ' <span class="arr">' + (state.sortDir > 0 ? '▲' : '▼') + '</span>' : '';
      return '<th class="' + (c[2] || '') + '"' + (c[0] ? ' data-sort="' + c[0] + '" title="Sort by ' + c[1] + '"' : '') + '>' + c[1] + arr + '</th>';
    }).join('');
    if (!rows.length) {
      return '<div class="boardwrap"><div class="empty">No ranked protocol matches these filters. Reset to see all ' + A.ranked + '.</div></div>';
    }
    var body = rows.map(function (r) {
      return '<tr data-slug="' + esc(r.slug) + '" class="' + (r.rank <= 3 ? 'top3 ' : '') + (state.selected === r.slug ? 'sel' : '') + '" title="Open detail for ' + esc(r.name) + '">' +
        '<td class="l rank">' + r.rank + '</td>' +
        '<td class="l"><span class="pname">' + esc(r.name) + '</span>' + (r.watchlist ? '<span class="wl">WATCHLIST</span>' : '') +
        '<div class="pslug">' + esc(r.slug) + '</div></td>' +
        '<td class="l cat">' + esc(r.category) + '</td>' +
        '<td>' + money(r.tvl_usd) + '</td><td>' + changeText(r) + '</td><td>' + ageText(r) + '</td>' +
        '<td class="l chains" title="' + esc(r.chains.join(', ')) + '">' + esc(r.chains.slice(0, 3).join(', ')) +
        (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') + '</td>' +
        '<td class="val">' + money(r.valuation_usd) + '</td>' +
        '<td><span class="odds"><span class="bar"><i style="width:' + Math.round(r.odds * 100) + '%"></i></span><span class="p">' + pct(r.odds) + '</span></span></td>' +
        '<td class="imp">' + money(r.implied_value_usd) + '</td>' +
        '<td class="farm"><b>' + esc(r.farm_cost) + '</b><br>' + esc(r.farm_time) + '</td></tr>';
    }).join('');
    return '<div class="boardwrap"><table aria-label="Ranked pre-token protocols"><thead><tr>' + head +
      '</tr></thead><tbody>' + body + '</tbody></table></div>';
  }

  /* ---------------- detail ------------------------------------------------- */
  function detail(r) {
    var peer = R.peers[r.category] || { n: 0, token_rate: 0, n_mcap: 0, median_mcap_tvl: null };
    var steps = r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    return '<section class="detail" id="detail" aria-label="Detail for ' + esc(r.name) + '">' +
      '<div class="head"><div><h2><span class="rk">#' + r.rank + '</span>' + esc(r.name) +
      (r.watchlist ? '<span class="wl">WATCHLIST</span>' : '') + '</h2>' +
      '<div class="sub">' + esc(r.slug) + ' · ' + esc(r.category) + ' · ' + esc(r.chains.join(', ')) +
      ' · listed ' + esc(r.listed_at || 'date not recorded') + (r.age_days == null ? '' : ' (' + ageText(r).replace(/<[^>]+>/g, '') + ' tracked with no token recorded)') + '</div></div>' +
      '<button type="button" class="close" id="closeDetail">Close ✕</button></div>' +
      '<div class="breakdown">' +
        bd(money(r.tvl_usd), 'TVL in snapshot', '7d ' + (r.change_7d == null ? 'not reported' : (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(1) + '%'), '') +
        bd(money(r.valuation_usd), 'Median valuation', '80% interval ' + money(r.valuation_pi80_usd[0]) + ' – ' + money(r.valuation_pi80_usd[1]), '') +
        bd(pct(r.odds, 1), 'Peer token odds', 'category base rate ' + pct(peer.token_rate) + ' (n=' + peer.n + ')', 'a') +
        bd(money(r.implied_value_usd), 'Implied value', money(r.valuation_usd) + ' × ' + pct(r.odds, 1) + ' — rank #' + r.rank + ' of ' + A.ranked, 'g') +
      '</div>' +
      '<div class="grid"><div><h3>Farm plan — ' + esc(r.farm_cost) + ' · ' + esc(r.farm_time) + '</h3>' +
      '<ol class="steps">' + steps + '</ol></div>' +
      '<div><h3>Why this rank</h3><div class="kv">' +
        kv('Size-curve slope', V.slope_log_tvl.toFixed(3) + ' log-log') +
        kv('Valuation at $100M TVL', money(V.intercept_usd_at_100m_tvl)) +
        kv('Implied mcap / TVL', (r.valuation_usd / r.tvl_usd).toFixed(3) + '×') +
        kv('Category median mcap/TVL', peer.median_mcap_tvl == null ? 'no mcap peers' : peer.median_mcap_tvl.toFixed(3) + '× (n=' + peer.n_mcap + ')') +
        kv('Chains live', String(r.chains.length)) +
        kv('Watchlist (≥' + money(R.floor_usd) + ', no token)', r.watchlist ? 'yes' : 'no — below floor or filtered name') +
      '</div><p class="note">Implied value is this entry\'s claim, not a prediction that a token will launch: ' +
      'odds are a peer base-rate from the snapshot cross-section, valuation is a median with a wide interval, ' +
      'and neither includes airdrop share, unlock dilution or your farming cost. Size positions so being wrong is cheap.</p></div></div></section>';
  }
  function bd(v, k, s, cls) {
    return '<div class="bd"><div class="v ' + cls + '">' + v + '</div><div class="k">' + k + '</div><div class="s">' + s + '</div></div>';
  }
  function kv(k, v) { return '<div><span>' + esc(k) + '</span><b>' + esc(v) + '</b></div>'; }

  /* ---------------- methodology -------------------------------------------- */
  function scatter() {
    var pts = R.size_curve, W = 560, H = 300, pad = 44;
    var xs = pts.map(function (p) { return p[0]; }), ys = pts.map(function (p) { return p[1]; });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
    var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    var X = function (v) { return pad + (v - x0) / (x1 - x0) * (W - pad - 12); };
    var Y = function (v) { return H - pad - (v - y0) / (y1 - y0) * (H - pad - 14); };
    // Fit line from the reported coefficients: log mcap = a + slope*(log TVL - log 1e8)
    var a = Math.log(V.intercept_usd_at_100m_tvl), slope = V.slope_log_tvl;
    var fitY = function (log10tvl) { return (a + slope * (log10tvl * Math.LN10 - Math.log(1e8))) / Math.LN10; };
    var circles = pts.map(function (p) {
      return '<circle class="pt" cx="' + X(p[0]).toFixed(1) + '" cy="' + Y(p[1]).toFixed(1) + '" r="2.6"/>';
    }).join('');
    var ticks = [7, 8, 9, 10].filter(function (t) { return t >= x0 && t <= x1; }).map(function (t) {
      return '<line class="grid-l" x1="' + X(t) + '" y1="10" x2="' + X(t) + '" y2="' + (H - pad) + '"/>' +
        '<text class="lbl" x="' + X(t) + '" y="' + (H - pad + 16) + '" text-anchor="middle">$' + money(Math.pow(10, t)) + '</text>';
    }).join('');
    return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Size curve: log market cap against log TVL for ' + pts.length + ' protocols with a recorded market cap, with the Huber fit line">' +
      ticks + circles +
      '<line class="fit" x1="' + X(x0) + '" y1="' + Y(fitY(x0)) + '" x2="' + X(x1) + '" y2="' + Y(fitY(x1)) + '"/>' +
      '<line class="axis" x1="' + pad + '" y1="' + (H - pad) + '" x2="' + (W - 12) + '" y2="' + (H - pad) + '"/>' +
      '<text class="lbl" x="' + (W - 12) + '" y="' + (H - 8) + '" text-anchor="end">TVL (log) →</text>' +
      '<text class="lbl" x="6" y="18">mcap (log) ↑</text></svg>';
  }
  function calibration() {
    var rows = O.calibration.filter(function (c) { return c.n > 0; });
    var W = 560, H = 210, pad = 40, bw = (W - pad - 14) / rows.length;
    var bars = rows.map(function (c, i) {
      var x = pad + i * bw, ph = c.predicted * (H - pad - 16), oh = c.observed * (H - pad - 16);
      return '<rect class="cal-p" x="' + (x + 3) + '" y="' + (H - pad - ph) + '" width="' + (bw / 2 - 4) + '" height="' + ph + '"/>' +
        '<rect class="cal-o" x="' + (x + bw / 2) + '" y="' + (H - pad - oh) + '" width="' + (bw / 2 - 4) + '" height="' + oh + '"/>' +
        '<text class="lbl" x="' + (x + bw / 2) + '" y="' + (H - pad + 15) + '" text-anchor="middle">' + (c.decile * 10) + 's</text>';
    }).join('');
    return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Odds calibration by predicted decile: amber predicted, green observed">' +
      bars + '<line class="axis" x1="' + pad + '" y1="' + (H - pad) + '" x2="' + (W - 12) + '" y2="' + (H - pad) + '"/>' +
      '<text class="lbl" x="' + pad + '" y="14">predicted odds decile →</text>' +
      '<text class="lbl" x="' + (W - 12) + '" y="14" text-anchor="end">amber predicted · green observed</text></svg>';
  }
  function coefTable(obj) {
    return '<table class="mini"><tbody>' + Object.keys(obj).map(function (k) {
      return '<tr><td class="l">' + esc(k.replace(/_/g, ' ')) + '</td><td>' + (obj[k] > 0 ? '+' : '') + obj[k].toFixed(3) + '</td></tr>';
    }).join('') + '</tbody></table>';
  }
  function methodology() {
    var reasons = Object.keys(A.structural_reasons).map(function (k) {
      return '<li>' + esc(k) + ': <b>' + A.structural_reasons[k] + '</b></li>';
    }).join('');
    return '<section class="method" id="method"><h2>Methodology — fitted on the snapshot, checked out-of-fold</h2>' +
      '<p class="intro">Two peer models, both re-fitted from the sealed snapshot on every run of main.ts (fixed CV seed, ' +
      'byte-identical output). Ridge strengths are chosen by repeated stratified 5-fold cross-validation; every metric on the cover ' +
      'is out-of-fold, not in-sample. The walk-forward number is a listed-at time split — the honest out-of-time proxy a single snapshot allows.</p>' +
      '<div class="cards">' +
      '<div class="card"><h3><span class="tag">MODEL 1 · VALUATION</span>Huber size curve</h3>' +
        '<p><span class="big">' + money(V.intercept_usd_at_100m_tvl) + '</span> median mcap at $100M TVL, slope <b>' + V.slope_log_tvl.toFixed(3) + '</b> (log-log).</p>' +
        '<p>log(mcap) ~ log(TVL) + category, Huber IRLS (k=1.345, MAD scale ' + V.residual_scale_log.toFixed(2) + '), category ridge λ=' + V.lambda +
        ', trained on the ' + V.n_train + ' protocols recording a positive market cap. exp(prediction) is a <b>median</b>: the mean (Duan smearing ≈11×) ' +
        'is dominated by a few extreme mcap/TVL outliers and is not used.</p>' +
        '<ul><li>CV median pred/actual ratio: <b>×' + V.cv_median_ratio.toFixed(2) + '</b></li>' +
        '<li>CV median fold error: <b>' + V.cv_median_fold_error.toFixed(1) + '×</b> · within 2×: ' + pct(V.cv_within_2x) + '</li>' +
        '<li>CV RMSE: ' + V.cv_rmse_log.toFixed(2) + ' log units — intervals on the detail view are honestly wide</li></ul>' + scatter() + '</div>' +
      '<div class="card"><h3><span class="tag">MODEL 2 · PEER ODDS</span>Logistic has-token</h3>' +
        '<p><span class="big a">AUC ' + O.cv_auc.toFixed(3) + '</span> · Brier ' + O.cv_brier.toFixed(3) + ' (constant ' + O.constant_brier.toFixed(3) + ')</p>' +
        '<p>has_token ~ log TVL + log1p(chains) + clipped 7d change + <b>log1p(age since listed_at)</b> + age-missing flag + category, ' +
        'L2 λ=' + O.lambda + ', all ' + O.n_train + ' protocols. Age is the strongest single addition: protocols tracked longer without a token ' +
        'are likelier to have launched one — read odds as a peer base-rate, never a launch date.</p>' + coefTable(O.coefficients) + calibration() + '</div>' +
      '<div class="card"><h3><span class="tag">ACCOUNTING</span>All ' + A.total + ', no silent drops</h3>' +
        '<ul><li><b>' + A.ranked + ' ranked</b> — record no token, not structural (watchlist ' + A.watchlist_ranked + '/' + A.watchlist_total + ')</li>' +
        '<li><b>' + A.token_trades + ' set aside</b> — token already trades (gecko_id or symbol recorded)</li>' +
        '<li><b>' + A.structural + ' set aside</b> — wrapped / staked / bridged / exchange / versioned:</li></ul><ul>' + reasons + '</ul>' +
        '<p>Walk-forward proxy: train on protocols listed before ' + esc(O.wf_cut_listed_at) + ' (n=' + O.wf_n_train + '), test on later listings (n=' + O.wf_n_test +
        '): AUC <b>' + O.wf_auc.toFixed(3) + '</b>, Brier ' + O.wf_brier.toFixed(3) + '. Weaker than CV, as expected — newer listings have had less time to launch.</p>' +
        '<p><b>Caveats.</b> One cross-section, no launch dates, no points/airdrop data in the snapshot. The 7d-change coefficient is negative in a down week; ' +
        'treat it as cross-sectional correlation, not a signal to chase fallers. Implied value excludes airdrop share, dilution and farming cost.</p></div>' +
      '</div></section>';
  }

  /* ---------------- render + wiring ---------------------------------------- */
  function render(keepFocus) {
    var rows = sorted(filtered());
    var sel = R.rows.filter(function (r) { return r.slug === state.selected; })[0];
    var active = document.activeElement, activeId = active && active.id;
    var selStart = active && active.selectionStart;
    app.innerHTML = '<div class="wrap">' + cover() + controls() +
      '<p class="showing">Showing <b>' + rows.length + '</b> of ' + A.ranked + ' ranked protocols' +
      (state.wlOnly ? ' · watchlist only' : '') + (state.cat ? ' · ' + esc(state.cat) : '') +
      (state.chain ? ' · on ' + esc(state.chain) : '') + ' · sorted by ' + esc(state.sortKey) +
      ' · click a row for its detail and farm plan</p>' +
      (sel ? detail(sel) : '') + board(rows) + methodology() +
      '<footer><span>Source: ' + esc(R.source) + '</span><span>as of ' + esc(R.as_of) + '</span>' +
      '<span>Node 22 standard library only · deterministic: two runs, identical bytes</span>' +
      '<span>Implied value is this entry\'s claim, not make.fun\'s</span></footer></div>';
    app.setAttribute('aria-busy', 'false');
    wire();
    if (keepFocus && activeId) {
      var el = document.getElementById(activeId);
      if (el) { el.focus(); if (selStart != null && el.setSelectionRange) el.setSelectionRange(selStart, selStart); }
    }
  }
  function wire() {
    var q = document.getElementById('q');
    q.addEventListener('input', function () { state.q = q.value; render(true); });
    document.getElementById('cat').addEventListener('change', function (e) { state.cat = e.target.value; render(); });
    document.getElementById('chain').addEventListener('change', function (e) { state.chain = e.target.value; render(); });
    document.getElementById('odds').addEventListener('change', function (e) { state.minOdds = parseFloat(e.target.value) || 0; render(); });
    document.getElementById('wl').addEventListener('change', function (e) { state.wlOnly = e.target.checked; render(); });
    document.getElementById('reset').addEventListener('click', function () {
      state = { q: '', cat: '', chain: '', minOdds: 0, wlOnly: false, sortKey: 'rank', sortDir: 1, selected: state.selected };
      render();
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-chip]'), function (chip) {
      chip.addEventListener('click', function () {
        state.cat = state.cat === chip.getAttribute('data-chip') ? '' : chip.getAttribute('data-chip');
        render();
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('th[data-sort]'), function (th) {
      th.addEventListener('click', function () {
        var key = th.getAttribute('data-sort');
        if (state.sortKey === key) state.sortDir = -state.sortDir;
        else { state.sortKey = key; state.sortDir = 1; }
        render();
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('tbody tr[data-slug]'), function (tr) {
      tr.addEventListener('click', function () {
        state.selected = tr.getAttribute('data-slug');
        render();
        var d = document.getElementById('detail');
        if (d) d.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
    var close = document.getElementById('closeDetail');
    if (close) close.addEventListener('click', function () { state.selected = ''; render(); });
  }
  render();
  if (state.selected) {
    var d0 = document.getElementById('detail');
    if (d0 && params.get('scroll') !== '0') d0.scrollIntoView();
  }
  if (params.get('view') === 'method') {
    var m = document.getElementById('method');
    if (m) m.scrollIntoView();
  }
})();
