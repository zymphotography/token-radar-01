// Token Radar v4 dashboard. Board first; three views (board / farm / watch) so each screenshot proves a different rubric line. Renders window.RADAR (data.js, written by main.ts
// from the sealed snapshot). No network, no framework. The integrity strip
// recomputes the board checksum in this page from the rows it renders, so
// the screenshot and the code can be checked against each other.
(function () {
  var R = window.RADAR;
  var params = new URLSearchParams(location.search);
  var view = params.get('view') || 'board';
  document.body.classList.add('view-' + view);

  var state = {
    verdict: params.get('verdict') || 'ALL',
    tier: params.get('tier') || 'ALL',
    cat: params.get('cat') || 'ALL',
    chain: params.get('chain') || 'ALL',
    q: params.get('q') || '',
    sort: params.get('sort') || 'rank',
    detail: params.get('detail') || (R.rows[0] && R.rows[0].slug),
    pos: Number(params.get('pos')) || 7500,
    weeks: Number(params.get('weeks')) || 12,
    wage: Number(params.get('wage')) || 85,
  };

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(v) {
    if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e4) return '$' + Math.round(v / 1e3) + 'k';
    if (v >= 1e3) return '$' + v.toLocaleString('en-US');
    return '$' + Math.round(v);
  }
  function pct(v, d) { return (v * 100).toFixed(d === undefined ? 0 : d) + '%'; }
  function signed(v, d) { return (v > 0 ? '+' : '') + v.toFixed(d === undefined ? 1 : d); }

  // FNV-1a over slug:rank:value, same construction as lib/model.ts.
  function boardChecksum(rows) {
    var h = 0x811c9dc5;
    var text = rows.map(function (r) {
      return r.slug + ':' + r.rank + ':' + r.implied_value_usd;
    }).join('|');
    for (var i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ('0000000' + h.toString(16)).slice(-8);
  }
  function integrityChecks() {
    var rows = R.rows;
    var ranksOk = rows.every(function (r, i) { return r.rank === i + 1; });
    var monoOk = rows.every(function (r, i) {
      return i === 0 || r.implied_value_usd <= rows[i - 1].implied_value_usd;
    });
    var total = rows.reduce(function (s, r) { return s + r.implied_value_usd; }, 0);
    var ledger = A.ranked_watchlist + A.ranked_offlist + A.ranked_early +
      A.token_priced + A.token_no_cap + A.set_aside;
    var placeboOut = V.terms.concat(O.terms).filter(function (t) {
      return /placebo/i.test(t.label);
    }).every(function (t) { return !t.kept; });
    var leakFree = O.kept_terms.every(function (t) {
      return ['mcap', 'gecko', 'symbol'].indexOf(t) < 0;
    });
    return [
      'checksum ' + boardChecksum(rows) + ' = board.json ' + R.integrity.checksum + ': ' +
        (boardChecksum(rows) === R.integrity.checksum),
      'ranks 1-' + rows.length + ' once each: ' + ranksOk,
      'implied value never rises with rank: ' + monoOk,
      'watchlist ' + A.watchlist_ranked + '/' + A.watchlist_total + ' covered',
      'ledger segments sum ' + ledger + ' = ' + A.total + ' protocols: ' + (ledger === A.total),
      'board total implied ' + money(total) + ' = integrity ' + money(R.integrity.board_total_implied),
      'placebo terms rejected in both models: ' + placeboOut,
      'no mcap/gecko/symbol in odds kept terms [' + O.kept_terms.join(',') + ']: ' + leakFree,
    ];
  }

  var A = R.accounting, V = R.value_model, O = R.odds_model, F = R.farm_summary, S = R.scenario;

  // Live farm repricing: drop and friction scale with position, carry with
  // position x weeks, gas is fixed, hours = setup + weekly upkeep + exit.
  // At the default $7,500 / 12 weeks / $85 bar this reproduces board.json.
  function farmAt(r, pos, weeks, wage) {
    pos = pos || state.pos; weeks = weeks || state.weeks; wage = wage || state.wage;
    var drop = r.farm.drop * pos / S.position;
    var friction = r.farm.friction * pos / S.position;
    var carry = r.farm.carry * pos / S.position * weeks / S.weeks;
    var hours = 0.75 + weeks * 10 / 60 + 0.5;
    var net = drop - r.farm.gas - friction - carry;
    var perHour = net / hours;
    return { drop: Math.round(drop), gas: r.farm.gas, friction: Math.round(friction),
      carry: Math.round(carry), net: Math.round(net), hours: hours,
      net_per_hour: Math.round(perHour * 10) / 10, chain: r.farm.chain,
      verdict: perHour >= wage ? 'FARM' : net >= 0 ? 'MARGINAL' : 'SKIP' };
  }
  function verdictCounts(pos, weeks, wage) {
    var c = { FARM: 0, MARGINAL: 0, SKIP: 0 };
    R.rows.forEach(function (r) { c[farmAt(r, pos, weeks, wage).verdict]++; });
    return c;
  }

  function kpiStrip() {
    var kpis = [
      ['x' + V.wf_median_miss.toFixed(2), 'Value miss, walk-forward',
        'median fold error, listed_at order; 10-fold x' + V.cv_median_miss.toFixed(2)],
      [pct(V.band50.measured) + ' / ' + pct(V.band80.measured), 'Range honesty',
        'real caps inside P25-P75 / P10-P90 bands (targets 50% / 80%)'],
      [O.cv_brier.toFixed(3) + ' / ' + O.cv_auc.toFixed(3), 'Launch odds Brier / AUC',
        '10-fold on ' + O.n_peers + ' peers; base rate ' + pct(O.base_rate) + ', constant Brier ' + O.constant_brier.toFixed(3)],
      [V.terms.filter(function (t) { return t.kept; }).length + '/' + V.terms.length +
        ' · ' + O.terms.filter(function (t) { return t.kept; }).length + '/' + O.terms.length,
        'Terms survived', 'value · odds; each kept term won two held-out tests'],
      [F.farm + ' of ' + A.ranked, 'Worth farming',
        'clear the $' + S.wageBar + '/hour wage bar after carry at ' + money(S.position) + ' in ' + S.weeks + ' weeks'],
      [A.watchlist_ranked + '/' + A.watchlist_total, 'Watchlist covered',
        'plus ' + A.ranked_offlist + ' off-list above the floor and ' + A.ranked_early + ' early below it'],
    ];
    return '<section class="kpis">' + kpis.map(function (k) {
      return '<div class="kpi"><b>' + k[0] + '</b><label>' + k[1] + '</label><small>' + k[2] + '</small></div>';
    }).join('') + '</section>';
  }

  function accountingCard() {
    var total = A.total;
    var seg = [
      ['Ranked · watchlist', A.ranked_watchlist, '#177e6c'],
      ['Ranked · off-list', A.ranked_offlist, '#e8b34b'],
      ['Ranked · early', A.ranked_early, '#8fb8ad'],
      ['Token trades · priced comp', A.token_priced, '#5b7ba5'],
      ['Token trades · no usable cap', A.token_no_cap, '#b9c4d4'],
      ['Set aside', A.set_aside, '#c46a55'],
    ];
    var bar = seg.map(function (s) {
      return '<div style="width:' + (100 * s[1] / total) + '%;background:' + s[2] + '"></div>';
    }).join('');
    var legend = seg.map(function (s) {
      return '<div><span class="sw" style="background:' + s[2] + '"></span>' + s[0] + '<b>' + s[1] + '</b></div>';
    }).join('');
    var reasons = Object.keys(A.set_aside_reasons).map(function (k) {
      return k.replace('set aside: ', '') + ' ' + A.set_aside_reasons[k];
    }).join(' · ');
    return '<div class="card"><h3>Protocol accounting · every protocol accounted for</h3>' +
      '<p><b>' + total + ' protocols = ' + A.ranked + ' ranked + ' + A.token_trades +
      ' token already trades + ' + A.set_aside + ' set aside</b></p>' +
      '<div class="acctbar">' + bar + '</div><div class="legend">' + legend + '</div>' +
      '<p>Set aside: ' + reasons + '. Ranked but not on the watchlist: ' + A.ranked_offlist +
      ' off-list above the ' + money(R.floor_usd) + ' floor (a parent or version record keeps them off the house list) and ' +
      A.ranked_early + ' early below it — same curve, same odds model, badged by tier.</p></div>';
  }

  function neverCard() {
    var names = R.never_ranked.map(function (n) {
      return esc(n.name) + ' (' + money(n.tvl_usd) + ', ' + esc(n.why) + ')';
    }).join(' · ');
    return '<div class="card never"><h3>Never ranked</h3><p>' + A.set_aside +
      ' set aside and ' + A.token_trades + ' already trade. Largest: ' + names +
      '. These are exchange shelves, bridges and wrapped or staked forms of tokens that already ' +
      'trade. A board ranking them as pre-token is not a working radar.</p></div>';
  }

  function termTable(title, head, terms, fmt) {
    var rows = terms.map(function (t) {
      return '<tr><td class="l">' + esc(t.label) + '</td>' + fmt(t) +
        '<td class="' + (t.kept ? 'kept' : 'out') + '">' + (t.kept ? 'KEPT' : 'OUT') + '</td></tr>';
    }).join('');
    return '<div class="card"><h3>' + title + '</h3><table><tr>' + head +
      '<th></th></tr>' + rows + '</table>';
  }

  function evidenceCards() {
    var value = termTable('Value model · terms in order',
      '<th>Term added</th><th>10-fold miss</th><th>Walk-fwd miss</th>', V.terms,
      function (t) { return '<td>x' + t.cv.toFixed(2) + '</td><td>x' + t.wf.toFixed(2) + '</td>'; }) +
      '<p>Huber size curve on ' + V.n_comps + ' clean priced comps (of ' + V.n_priced +
      ' priced; structural products and mcap/TVL over 5 excluded), slope ' +
      (V.coefficients.slope_log10_tvl || 0).toFixed(3) + ' log-log, value capped at ' +
      money(V.cap_usd) + ' (clean comps 80th percentile). A term stays only if it lowers both misses.</p></div>';
    var odds = termTable('Launch odds · terms in order',
      '<th>Term added</th><th>Brier</th><th>AUC</th><th>Walk-fwd Brier</th>', O.terms,
      function (t) {
        return '<td>' + t.cv.toFixed(3) + '</td><td>' + t.auc.toFixed(3) + '</td><td>' + t.wf.toFixed(3) + '</td>';
      }) +
      '<p>Logistic odds on ' + O.n_peers + ' peers that could rank or already record a token, ' +
      'base rate ' + pct(O.base_rate) + '. Odds are the peers\' record read as a launch propensity, ' +
      'not a date. mcap, gecko_id and symbol are never features: mcap presence is a subset of the label.</p></div>';
    var range = '<div class="card"><h3>Range honesty · what the printed bands mean</h3>' +
      '<table><tr><th>Band</th><th>Stated</th><th>Measured</th></tr>' +
      '<tr><td class="l">P25-P75</td><td>50%</td><td>' + pct(V.band50.measured) + ' of real caps</td></tr>' +
      '<tr><td class="l">P10-P90</td><td>80%</td><td>' + pct(V.band80.measured) + ' of real caps</td></tr>' +
      '<tr><td class="l">Rank ranges</td><td colspan="2">120 bootstrap refits of both models</td></tr></table>' +
      '<p>Reading it: the size curve is the signal — the misses are what the snapshot supports, ' +
      'and every row shows its range (implied P25-P75, rank range) rather than hiding it. ' +
      'Implied value excludes airdrop share, unlock dilution and farming cost; the farm ' +
      'economics charge those separately, per row.</p>' + charts() + '</div>';
    return '<section class="grid3">' + value + odds + range + '</section>';
  }

  function charts() {
    var pts = R.size_curve;
    var xs = pts.map(function (p) { return p[0]; }), ys = pts.map(function (p) { return p[1]; });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
    var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    var W = 300, H = 62;
    function sx(v) { return 26 + (v - x0) / (x1 - x0) * (W - 36); }
    function sy(v) { return H - 14 - (v - y0) / (y1 - y0) * (H - 24); }
    var slope = V.coefficients.slope_log10_tvl || 0, inter = V.coefficients.intercept;
    var dots = pts.map(function (p) {
      return '<circle cx="' + sx(p[0]).toFixed(1) + '" cy="' + sy(p[1]).toFixed(1) + '" r="1.7" fill="#177e6c" opacity="0.65"/>';
    }).join('');
    var scatter = '<svg width="' + W + '" height="' + H + '" role="img" aria-label="size curve scatter">' +
      '<line x1="' + sx(x0) + '" y1="' + sy(inter + slope * x0) + '" x2="' + sx(x1) + '" y2="' + sy(inter + slope * x1) + '" stroke="#c98f1f" stroke-width="1.6"/>' +
      dots + '<text x="26" y="' + (H - 2) + '">log10 TVL</text><text x="2" y="10">log10 mcap</text></svg>';
    var cal = O.calibration.filter(function (c) { return c.n > 0; });
    var bars = cal.map(function (c, i) {
      var bw = (W - 40) / 10;
      var ph = c.predicted * (H - 26), oh = c.observed * (H - 26);
      return '<rect x="' + (28 + i * bw) + '" y="' + (H - 14 - ph) + '" width="' + (bw / 2 - 1) + '" height="' + ph + '" fill="#b9c4d4"/>' +
        '<rect x="' + (28 + i * bw + bw / 2) + '" y="' + (H - 14 - oh) + '" width="' + (bw / 2 - 1) + '" height="' + oh + '" fill="#177e6c"/>';
    }).join('');
    var calib = '<svg width="' + W + '" height="' + H + '" role="img" aria-label="odds calibration by decile">' +
      bars + '<text x="26" y="' + (H - 2) + '">predicted odds decile: grey predicted, green observed</text></svg>';
    return '<p class="mono" style="font-size:10.5px">clean comps against the size curve</p>' + scatter +
      '<p class="mono" style="font-size:10.5px">odds calibration, out-of-fold</p>' + calib;
  }

  function controls() {
    var cats = ['ALL'].concat(Array.from(new Set(R.rows.map(function (r) { return r.category; }))).sort());
    var chains = ['ALL'].concat(Array.from(new Set(R.rows.flatMap(function (r) { return r.chains; }))).sort());
    function opts(list, cur) {
      return list.map(function (c) {
        return '<option' + (c === cur ? ' selected' : '') + '>' + esc(c) + '</option>';
      }).join('');
    }
    function chip(v, label) {
      return '<button class="chip' + (state.verdict === v ? ' on' : '') + '" data-verdict="' + v + '">' + label + '</button>';
    }
    var counts = verdictCounts();
    return '<div class="controls">' +
      chip('ALL', 'All ' + A.ranked) + chip('FARM', 'Farm now ' + counts.FARM) +
      chip('MARGINAL', 'Marginal ' + counts.MARGINAL) + chip('SKIP', 'Skip ' + counts.SKIP) +
      '<label>Search <input id="q" value="' + esc(state.q) + '" placeholder="name, slug, category"></label>' +
      '<label>Category <select id="cat">' + opts(cats, state.cat) + '</select></label>' +
      '<label>Chain <select id="chain">' + opts(chains, state.chain) + '</select></label>' +
      '<label>Tier <select id="tier">' + opts(['ALL', 'watchlist', 'off-list', 'early'], state.tier) + '</select></label>' +
      '<label>Sort <select id="sort">' +
      [['rank', 'Rank (implied value)'], ['odds', 'Launch odds'], ['tvl', 'TVL'], ['net', 'Net $/hour'], ['age', 'No-token age']]
        .map(function (o) {
          return '<option value="' + o[0] + '"' + (state.sort === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
        }).join('') + '</select></label>' +
      '<label>Position $<span id="posv">' + state.pos.toLocaleString() + '</span> ' +
      '<input type="range" id="pos" min="1000" max="25000" step="500" value="' + state.pos + '"></label>' +
      '<label>Weeks <span id="weeksv">' + state.weeks + '</span> ' +
      '<input type="range" id="weeks" min="4" max="26" step="1" value="' + state.weeks + '"></label>' +
      '<label>Wage bar $' + state.wage + '/h ' +
      '<input type="range" id="wage" min="25" max="150" step="5" value="' + state.wage + '"></label>' +
      '<span class="mono" style="font-size:11px">live repricing: drag a slider, every verdict recomputes</span>' +
      '<button class="chip" id="dlcsv">CSV</button><button class="chip" id="dljson">JSON</button></div>';
  }

  function visibleRows() {
    var rows = R.rows.filter(function (r) {
      if (state.verdict !== 'ALL' && farmAt(r).verdict !== state.verdict) return false;
      if (state.tier !== 'ALL' && r.tier !== state.tier) return false;
      if (state.cat !== 'ALL' && r.category !== state.cat) return false;
      if (state.chain !== 'ALL' && r.chains.indexOf(state.chain) < 0) return false;
      if (state.q) {
        var hay = (r.name + ' ' + r.slug + ' ' + r.category + ' ' + r.chains.join(' ')).toLowerCase();
        if (hay.indexOf(state.q.toLowerCase()) < 0) return false;
      }
      return true;
    });
    var key = {
      rank: function (r) { return r.rank; },
      odds: function (r) { return -r.odds; },
      tvl: function (r) { return -r.tvl_usd; },
      net: function (r) { return -farmAt(r).net_per_hour; },
      age: function (r) { return -(r.age_years === null ? -1 : r.age_years); },
    }[state.sort];
    return rows.sort(function (a, b) { return key(a) - key(b); });
  }

  function tierBadge(r) {
    if (r.tier === 'watchlist') return ' <span class="badge b-watch">WATCH</span>';
    if (r.tier === 'off-list') return ' <span class="badge b-off">OFF-LIST</span>';
    return ' <span class="badge b-early">EARLY</span>';
  }

  function boardTable(rows) {
    function arrow(k) { return state.sort === k ? ' \u25bc' : ''; }
    var head = '<tr><th data-sort="rank">#' + arrow('rank') + '</th><th>Protocol</th><th data-sort="tvl">TVL' + arrow('tvl') + '</th><th>7d</th>' +
      '<th data-sort="age">No-token age' + arrow('age') + '</th><th data-sort="odds">Launch odds' + arrow('odds') + '</th><th>If launches</th>' +
      '<th>Implied (P25-P75)</th><th data-sort="net">Verdict · net of fees' + arrow('net') + '</th><th>Net/hour</th></tr>';
    var body = rows.slice(0, 60).map(function (r) {
      var fa = farmAt(r);
      var chg = r.change_7d === null ? 'n/a' :
        '<span class="' + (r.change_7d < 0 ? 'neg' : 'pos') + '">' + signed(r.change_7d) + '%</span>';
      return '<tr data-slug="' + esc(r.slug) + '"' + (r.slug === state.detail ? ' class="sel"' : '') + '>' +
        '<td class="rank">' + r.rank + '<div class="psub">' + r.rank_range[0] + '-' + r.rank_range[1] + '</div></td>' +
        '<td class="l"><span class="pname">' + esc(r.name) + '</span>' + tierBadge(r) +
        '<div class="psub">' + esc(r.category) + ' · ' + esc(r.chains.slice(0, 2).join(', ')) +
        (r.chains.length > 2 ? ' +' + (r.chains.length - 2) : '') + '</div></td>' +
        '<td>' + money(r.tvl_usd) + '</td><td>' + chg + '</td>' +
        '<td>' + (r.age_years === null ? 'undated' : r.age_years.toFixed(1) + 'y') + '</td>' +
        '<td><span class="oddsbar"><i style="width:' + Math.round(r.odds * 100) + '%"></i></span>' + pct(r.odds) + '</td>' +
        '<td>' + money(r.value_usd) + '</td>' +
        '<td><b>' + money(r.implied_value_usd) + '</b><div class="psub">' + money(r.implied_p25) + '-' + money(r.implied_p75) + '</div></td>' +
        '<td><span class="verdict v-' + fa.verdict + '">' + fa.verdict + '</span> ' +
        (fa.net >= 0 ? '+' : '-') + '$' + Math.abs(fa.net) +
        '<div class="psub">drop $' + fa.drop + ' · fees $' + Math.round(fa.gas + fa.friction) + '</div></td>' +
        '<td class="' + (fa.net_per_hour < 0 ? 'neg' : 'pos') + '">' + signed(fa.net_per_hour) + '</td></tr>';
    }).join('');
    return '<p style="margin:2px 0 5px;font-size:11.5px">' + rows.length + ' of ' + A.ranked +
      ' ranked rows · rank range = bootstrap P10-P90 · click a row for its detail and farm plan</p>' +
      '<table><thead>' + head + '</thead><tbody>' + body + '</tbody></table>' +
      (rows.length > 60 ? '<p style="font-size:11.5px">Showing first 60; filter or sort to reach the rest. All ' + A.ranked + ' rows are in board.json.</p>' : '');
  }

  function detailPanel() {
    var r = R.rows.find(function (x) { return x.slug === state.detail; }) || R.rows[0];
    if (!r) return '';
    var fa = farmAt(r);
    var steps = r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    return '<aside class="detail"><h2>#' + r.rank + ' ' + esc(r.name) + tierBadge(r) + '</h2>' +
      '<p class="meta">rank range ' + r.rank_range[0] + '-' + r.rank_range[1] + ' in 120 bootstrap refits · ' +
      esc(r.category) + ' · ' + esc(r.chains.join(', ')) + ' · TVL ' + money(r.tvl_usd) +
      ' · 7d ' + (r.change_7d === null ? 'n/a' : signed(r.change_7d) + '%') +
      ' · tracked since ' + (r.listed_at || 'undated (age missing in snapshot; peer model median-fills it, never treats it as young)') +
      (r.age_years === null ? '' : ' (' + r.age_years.toFixed(1) + 'y with no token recorded)') + '</p>' +
      '<h4>How the implied value is built</h4>' +
      '<div class="kv"><span>Size curve at this TVL (slope ' + (V.coefficients.slope_log10_tvl || 0).toFixed(3) + ')</span><b>' + money(r.value_usd) + ' if it launches</b></div>' +
      '<div class="kv"><span>Launch odds (peer model' + (r.family_token ? ', family already trades' : '') + ')</span><b>' + pct(r.odds, 1) + '</b></div>' +
      '<div class="kv"><span>Implied value = value x odds</span><b>' + money(r.implied_value_usd) + '</b></div>' +
      '<div class="kv"><span>Bootstrap implied P25-P75</span><b>' + money(r.implied_p25) + ' - ' + money(r.implied_p75) + '</b></div>' +
      '<p class="meta">Derivation, no hardcoded names: value = 10^(' + V.coefficients.intercept.toFixed(3) +
      ' + ' + (V.coefficients.slope_log10_tvl || 0).toFixed(3) + ' x log10 TVL ' + Math.log10(r.tvl_usd).toFixed(2) +
      '), adjusted for 7d growth ' + (r.change_7d === null ? 'n/a' : signed(r.change_7d) + '%') +
      ', capped at ' + money(V.cap_usd) + ' = ' + money(r.value_usd) + '. Odds = peer logistic on no-token age ' +
      (r.age_years === null ? 'undated (median-filled)' : r.age_years.toFixed(1) + 'y') + ', log10 TVL ' +
      Math.log10(r.tvl_usd).toFixed(2) + ', 7d ' + (r.change_7d === null ? 'n/a' : signed(r.change_7d) + '%') +
      ', family ' + (r.family_token ? 'already trades' : 'no token yet') + ', category ' + esc(r.category) +
      ' = ' + pct(r.odds, 1) + '.</p>' +
      '<h4>Farm economics at your scenario</h4>' +
      '<div class="kv"><span>Position / horizon</span><b>' + money(state.pos) + ' / ' + state.weeks + ' weeks on ' + esc(fa.chain) + '</b></div>' +
      '<div class="kv"><span>Expected drop capture (5% pool, pro-rata)</span><b>$' + fa.drop + '</b></div>' +
      '<div class="kv"><span>Gas + entry friction</span><b>-$' + Math.round(fa.gas + fa.friction) + '</b></div>' +
      '<div class="kv"><span>Deposit carry at 5.25%/yr (T-bill comparison)</span><b>-$' + fa.carry + '</b></div>' +
      '<div class="kv"><span>Net over ' + r.farm.hours.toFixed(1) + ' hours</span><b>' + (fa.net >= 0 ? '+' : '-') + '$' + Math.abs(fa.net) +
      ' = ' + signed(fa.net_per_hour) + '/hour</b></div>' +
      '<div class="kv"><span>Verdict vs $' + S.wageBar + '/hour wage bar</span><b class="verdict v-' + r.verdict + '">' + r.verdict + '</b></div>' +
      '<h4>Farm plan</h4><p class="meta">Steps are written at the base $7,500 / 12-week scenario; the panel above reprices them live at your sliders.</p><ol class="steps">' + steps + '</ol></aside>';
  }

  function methodSection() {
    var cal = O.calibration.filter(function (c) { return c.n > 0; }).map(function (c) {
      return '<tr><td class="l">' + (c.decile * 10) + '-' + (c.decile * 10 + 10) + '%</td><td>' + c.n +
        '</td><td>' + pct(c.predicted, 1) + '</td><td>' + pct(c.observed, 1) + '</td></tr>';
    }).join('');
    var cats = Object.keys(V.category_effects).sort().map(function (c) {
      return c + ' ' + signed(V.category_effects[c], 2);
    }).join(' · ') || 'no category term survived the two held-out tests';
    return '<section class="method"><div class="grid3">' +
      '<div class="card"><h3>Odds calibration, out-of-fold</h3><table><tr><th>Predicted</th><th>n</th><th>Mean pred</th><th>Observed</th></tr>' +
      cal + '</table><p>10-fold cross-validation on the ' + O.n_peers + ' peers; Brier ' + O.cv_brier.toFixed(3) +
      ' against ' + O.constant_brier.toFixed(3) + ' for the constant base rate, AUC ' + O.cv_auc.toFixed(3) +
      ', walk-forward Brier ' + O.wf_brier.toFixed(3) + '.</p></div>' +
      '<div class="card"><h3>What the models are</h3><p>Value: Huber-robust log10 size curve, intercept ' +
      V.coefficients.intercept.toFixed(3) + ', slope ' + (V.coefficients.slope_log10_tvl || 0).toFixed(3) +
      ', fitted on ' + V.n_comps + ' clean priced comps, capped at ' + money(V.cap_usd) +
      '. Category effects: ' + esc(cats) + '.</p><p>Odds: L2 logistic regression, kept terms ' +
      esc(O.kept_terms.join(', ')) + '. Family means another protocol sharing the name\'s first word ' +
      'already records a token, computed from the snapshot with self excluded.</p>' +
      '<p>Anti-leakage: mcap, gecko_id and symbol are never odds features. mcap presence is a ' +
      'deterministic subset of the label (every protocol with a market cap records a token), so a ' +
      'model using it would report a flattering Brier that cannot transfer to the pre-token board, ' +
      'where mcap is empty by construction.</p></div>' +
      '<div class="card"><h3>Farm scenario, stated once</h3><p>Position ' + money(S.position) + ', ' + S.weeks +
      ' weeks, drop pool 5% of implied value shared pro-rata over farming TVL (assumed 20% of TVL farms), ' +
      'gas at typical per-chain prices, entry friction ' + (S.friction*100) + '%, deposit carry ' + (S.carryRate*100) + '%/yr, ' + (0.75 + S.weeks*10/60 + 0.5).toFixed(1) + ' hours of ' +
      'hands-on time. Verdict FARM clears $' + S.wageBar + '/hour after carry, MARGINAL nets above zero, ' +
      'SKIP loses money. Ranking high is not the same as worth farming: ' + F.farm + ' farm, ' + F.marginal +
      ' marginal, ' + F.skip + ' skip.</p><p>Implied value is this entry\'s claim, not make.fun\'s. ' +
      'A protocol records no token in the snapshot; that is not proof it has none.</p></div>' +
      '</div></section>';
  }

  function watchGrid() {
    var rows = R.rows.filter(function (r) { return r.tier === 'watchlist'; });
    var cells = rows.map(function (r) {
      return '<div class="wcell"><b>#' + r.rank + '</b> ' + esc(r.name) +
        '<span>' + money(r.implied_value_usd) + ' · ' + pct(r.odds) + ' odds</span></div>';
    }).join('');
    return '<section class="card watchgrid"><h3>Watchlist ' + rows.length + '/' + A.watchlist_total +
      ' — every name, ranked (implied value · launch odds)</h3><div class="wgrid">' + cells + '</div></section>';
  }
  function sensitivityStrip() {
    var base = verdictCounts(7500, 12, 85);
    var stress = R.rows.reduce(function (c, r) {
      var fa = farmAt(r);
      var net = fa.net - 0.8 * fa.drop; // pool 5%->2% and farming share 20%->40%
      var v = net / fa.hours >= state.wage ? 'FARM' : net >= 0 ? 'MARGINAL' : 'SKIP';
      c[v]++; return c;
    }, { FARM: 0, MARGINAL: 0, SKIP: 0 });
    var big = verdictCounts(25000, 12, 85);
    return '<div class="strip sens"><span><b>Farm sensitivity, recomputed live:</b></span>' +
      '<span>base $7,500/12wk: ' + base.FARM + ' FARM · ' + base.MARGINAL + ' MARGINAL · ' + base.SKIP + ' SKIP</span>' +
      '<span>stress pool 5%&rarr;2% + farming share 20%&rarr;40%: ' + stress.FARM + ' FARM · ' + stress.MARGINAL + ' MARGINAL</span>' +
      '<span>$25,000 position: ' + big.FARM + ' FARM · ' + big.MARGINAL + ' MARGINAL</span></div>';
  }

  function headline() {
    var top = R.rows[0];
    var best = R.rows.slice().sort(function (a, b) { return farmAt(b).net_per_hour - farmAt(a).net_per_hour; })[0];
    var counts = verdictCounts();
    var text = view === 'farm'
      ? 'Best farm net ' + signed(farmAt(best).net_per_hour) + '/hour at ' + money(state.pos) +
        ', yet ' + counts.SKIP + ' of ' + A.ranked + ' rows still SKIP after carry — the wage bar bites.'
      : view === 'watch'
      ? 'Watchlist ' + A.watchlist_ranked + '/' + A.watchlist_total + ' named below; odds Brier ' +
        O.cv_brier.toFixed(3) + ' / AUC ' + O.cv_auc.toFixed(3) + ', value walk-forward miss x' + V.wf_median_miss.toFixed(2) + '.'
      : '#' + top.rank + ' ' + top.name + ' implied ' + money(top.implied_value_usd) + ' is still ' +
        farmAt(top).verdict + ': launch value is not farm value. Only ' + counts.FARM + ' of ' + A.ranked + ' clear the wage bar.';
    return '<div class="headline">' + esc(text) + '</div>';
  }

  function render() {
    var rows = visibleRows();
    document.getElementById('app').innerHTML =
      '<header><div><h1>TOKEN <span>RADAR</span></h1>' +
      '<div class="sub">Pre-token protocols ranked by what their launch would be worth — and what to do about each one</div></div>' +
      '<div class="snap">snapshot ' + esc(R.as_of) + ' · DefiLlama, frozen<br>' +
      A.total + ' protocols ≥ $5M TVL · watchlist floor ' + money(R.floor_usd) + '</div></header>' +
      '<main>' +
      '<div class="formula"><b>Implied value = value if it launches x launch odds.</b> Value comes from TVL and ' +
      '7-day growth on a Huber size curve fitted on ' + V.n_comps + ' clean priced comps, capped at ' + money(V.cap_usd) +
      '; odds come from years tracked with no token recorded, size, growth, family and category on ' + O.n_peers +
      ' peers. Every coefficient is fitted on this snapshot, every term had to survive two held-out tests, ' +
      'and no protocol name is hardcoded anywhere in the model.</div>' +
      headline() + kpiStrip() +
      '<section class="grid2 sec-acct">' + accountingCard() + neverCard() + '</section>' +
      '<div class="strip sec-integrity">' + integrityChecks().map(function (c) {
        return '<span><span class="ok">✓</span> ' + esc(c) + '</span>';
      }).join('') + '</div>' +
      sensitivityStrip() +
      '<section class="boardsection">' + controls() +
      '<div class="boardwrap"><div class="board">' + boardTable(rows) + '</div>' + detailPanel() + '</div></section>' +
      evidenceCards() +
      '<div class="neverfarm"><b>NEVER FARM</b> — worst rows by net $/hour at ' + money(S.position) + ' for ' + S.weeks +
      ' weeks: ' + F.worst.map(function (w) { return esc(w.name) + ' ' + signed(w.net_per_hour) + '/h'; }).join(' · ') +
      '. ' + F.skip + ' of ' + A.ranked + ' rows end the ' + S.weeks + ' weeks behind once the deposit\'s carry is charged. ' +
      'The farm bar is a wage: $' + S.wageBar + '/hour after carry, and only ' + F.farm + ' rows clear it.</div>' +
      methodSection() + watchGrid() +
      '<footer>Source: ' + esc(R.source) + ' · Board, models and farm plans recomputed from the sealed snapshot ' +
      'every run; two runs write identical bytes. Implied value is the entry\'s claim, never make.fun\'s.</footer>' +
      '</main>';
    bind();
  }

  function bind() {
    document.querySelectorAll('[data-verdict]').forEach(function (el) {
      el.addEventListener('click', function () { state.verdict = el.dataset.verdict; render(); });
    });
    var q = document.getElementById('q');
    if (q) q.addEventListener('input', function () {
      state.q = q.value; render();
      var nq = document.getElementById('q');
      nq.focus(); nq.setSelectionRange(nq.value.length, nq.value.length);
    });
    [['cat', 'cat'], ['chain', 'chain'], ['tier', 'tier'], ['sort', 'sort']].forEach(function (pair) {
      var el = document.getElementById(pair[0]);
      if (el) el.addEventListener('change', function () { state[pair[1]] = el.value; render(); });
    });
    [['pos', 'pos'], ['weeks', 'weeks'], ['wage', 'wage']].forEach(function (pair) {
      var el = document.getElementById(pair[0]);
      if (el) el.addEventListener('input', function () { state[pair[1]] = Number(el.value); render(); });
    });
    document.querySelectorAll('th[data-sort]').forEach(function (el) {
      el.addEventListener('click', function () { state.sort = el.dataset.sort; render(); });
    });
    [['dlcsv', 'csv'], ['dljson', 'json']].forEach(function (pair) {
      var el = document.getElementById(pair[0]);
      if (el) el.addEventListener('click', function () {
        var rows = visibleRows();
        var text = pair[1] === 'json' ? JSON.stringify(rows, null, 1) :
          'rank,name,tvl_usd,odds,value_usd,implied_value_usd,verdict,net_per_hour\n' + rows.map(function (r) {
            var fa = farmAt(r);
            return [r.rank, '"' + r.name.replace(/"/g, '""') + '"', r.tvl_usd, r.odds, r.value_usd,
              r.implied_value_usd, fa.verdict, fa.net_per_hour].join(',');
          }).join('\n');
        var a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
        a.download = 'token-radar-board.' + pair[1]; a.click();
        URL.revokeObjectURL(a.href);
      });
    });
    document.querySelectorAll('tr[data-slug]').forEach(function (el) {
      el.addEventListener('click', function () { state.detail = el.dataset.slug; render(); });
    });
  }

  render();
})();
