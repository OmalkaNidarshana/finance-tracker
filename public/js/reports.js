// Reports page: compare periods, follow a category, export and print.
(() => {
  'use strict';
  const { $, api, fmt, escapeHtml, formatDate, monthLabel, shiftMonth, todayStr, chartAxis, print, state } = window.App;
  const Icons = window.Icons;
  let current = null;

  // Each period is compared with the one before it, or the same months a year earlier.
  function period(key) {
    const now = todayStr().slice(0, 7), y = Number(now.slice(0, 4));
    const p = {
      month: { from: now, to: now, back: 1, label: monthLabel(now), versus: monthLabel(shiftMonth(now, -1)) },
      last: { from: shiftMonth(now, -1), to: shiftMonth(now, -1), back: 1, label: monthLabel(shiftMonth(now, -1)), versus: monthLabel(shiftMonth(now, -2)) },
      year: { from: `${y}-01`, to: now, back: 12, label: `${y} so far`, versus: `the same months of ${y - 1}` },
      lastyear: { from: `${y - 1}-01`, to: `${y - 1}-12`, back: 12, label: String(y - 1), versus: String(y - 2) },
      twelve: { from: shiftMonth(now, -11), to: now, back: 12, label: 'Last 12 months', versus: 'the 12 months before' }
    }[key];
    p.months = [];
    for (let m = p.from; m <= p.to; m = shiftMonth(m, 1)) p.months.push(m);
    return p;
  }
  const total = (rows, type, category) => rows.filter(r => r.type === type && (!category || r.category === category)).reduce((s, r) => s + r.total, 0);
  const plain = (n) => fmt(n).replace('Rs ', ''); // tables name the currency once, in the heading
  function change(now, before) {
    if (!before) return now ? 'new' : 'no change';
    const pct = Math.round(((now - before) / before) * 100);
    return pct === 0 ? 'no change' : `${pct > 0 ? '▲' : '▼'} ${Math.abs(pct)}% ${pct > 0 ? 'more' : 'less'}`;
  }

  async function load() {
    const p = period($('#report-period').value);
    const [now, before] = await Promise.all([
      api(`/api/reports?from=${p.from}&to=${p.to}`),
      api(`/api/reports?from=${shiftMonth(p.from, -p.back)}&to=${shiftMonth(p.to, -p.back)}`)
    ]);
    current = { p, rows: now.months, before: before.months };
    $('#export-entries').href = `/api/export/entries.csv?from=${p.from}&to=${p.to}`;
    render();
  }

  function summary() {
    const { rows, before, p } = current;
    const f = (r) => { const i = total(r, 'income'), o = total(r, 'expense'); return { i, o, net: i - o }; };
    const a = f(rows), b = f(before);
    return `
      ${Icons.stat(['💰', 'green'], 'Money in', fmt(a.i), b.i ? change(a.i, b.i) : '')}
      ${Icons.stat(['💸', 'orange'], 'Money out', fmt(a.o), b.o ? change(a.o, b.o) : '')}
      ${Icons.stat(a.net < 0 ? ['⚠️', 'red'] : ['🐷', 'pink'], a.net < 0 ? 'Overspent' : 'Left over', fmt(Math.abs(a.net)), a.i ? `${Math.round((a.net / a.i) * 100)}% of income` : '')}
      <p class="hint">${before.length ? `Compared with ${p.versus}` : `Nothing recorded for ${p.versus} to compare with`}</p>`;
  }
  function categoryTable(type) {
    const { rows, before } = current;
    const names = [...new Set([...rows, ...before].filter(r => r.type === type).map(r => r.category))]
      .map(c => ({ c, now: total(rows, type, c), was: total(before, type, c) })).sort((x, y) => y.now - x.now || y.was - x.was);
    if (!names.length) return Icons.empty('🍃', 'Nothing recorded.');
    return `<div class="table-wrap"><table><thead><tr><th>Category</th><th class="num">Now (Rs)</th><th class="num">Before (Rs)</th><th class="num">Change</th></tr></thead>
      <tbody>${names.map(n => `<tr><td>${Icons.tile(Icons.category(n.c, type), 'small')}${escapeHtml(n.c)}</td><td class="num">${plain(n.now)}</td><td class="num">${plain(n.was)}</td><td class="num">${change(n.now, n.was)}</td></tr>`).join('')}</tbody></table></div>`;
  }
  function monthTable() {
    const { rows, p } = current;
    return `<div class="table-wrap"><table><thead><tr><th>Month</th><th class="num">In (Rs)</th><th class="num">Out (Rs)</th><th class="num">Left (Rs)</th></tr></thead><tbody>${p.months.map(m => {
      const r = rows.filter(x => x.month === m), i = total(r, 'income'), o = total(r, 'expense');
      return `<tr><td>${monthLabel(m).slice(0, 3)} ${m.slice(0, 4)}</td><td class="num">${plain(i)}</td><td class="num">${plain(o)}</td><td class="num">${plain(i - o)}</td></tr>`;
    }).join('')}</tbody></table></div>`;
  }

  function render() {
    const { rows, p } = current;
    const several = p.months.length > 1;
    $('#report-summary').innerHTML = summary();
    $('#report-expenses').innerHTML = categoryTable('expense');
    $('#report-income').innerHTML = categoryTable('income');
    $('#report-charts').classList.toggle('hidden', !several);
    $('#report-months-block').classList.toggle('hidden', !several);
    if (!several) return;
    $('#report-months').innerHTML = monthTable();
    const select = $('#report-category'), keep = select.value;
    const names = [...new Set(rows.filter(r => r.type === 'expense').map(r => r.category))].sort((a, b) => total(rows, 'expense', b) - total(rows, 'expense', a));
    select.innerHTML = names.map(n => `<option>${escapeHtml(n)}</option>`).join('') || '<option value="">No spending yet</option>';
    if (names.includes(keep)) select.value = keep;
    draw();
  }

  function draw() {
    if (!current || current.p.months.length < 2) return;
    const { rows, p } = current;
    const by = (type, category) => p.months.map(m => total(rows.filter(r => r.month === m), type, category));
    bars($('#report-chart'), p.months, [{ key: 'in', label: 'in', values: by('income') }, { key: 'out', label: 'out', values: by('expense') }]);
    const c = $('#report-category').value;
    bars($('#report-trend'), p.months, [{ key: 'out', label: c, values: by('expense', c) }]);
  }

  // Grouped bars, one group per month. Point at (or use arrow keys on) a month to read it.
  function bars(box, months, series) {
    const W = box.clientWidth, H = box.clientHeight;
    const max = Math.max(...series.flatMap(s => s.values));
    if (!W || !H) return;
    if (!max) { box.innerHTML = '<p class="empty">Nothing recorded in this period.</p>'; return; }
    const L = 46, R = 6, T = 12, B = 28;
    const { top, ticks, compact } = chartAxis(max);
    const y = (v) => H - B - (v / top) * (H - T - B);
    const step = (W - L - R) / months.length;
    const w = Math.min(24, (step * 0.7 - 2 * (series.length - 1)) / series.length);
    const every = Math.ceil(34 / step);
    const x0 = (i) => L + step * i + (step - (w * series.length + 2 * (series.length - 1))) / 2;
    const bar = (x, v) => { const t = y(v), b = y(0), r = Math.min(4, w / 2, b - t); return v > 0 ? `M${x} ${b}V${t + r}Q${x} ${t} ${x + r} ${t}H${x + w - r}Q${x + w} ${t} ${x + w} ${t + r}V${b}Z` : ''; };
    box.innerHTML = `
      <svg tabindex="0" role="img" aria-label="Monthly totals. The table below lists every month.">
        ${ticks.map(f => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(top * f)}" y2="${y(top * f)}"/><text x="${L - 8}" y="${y(top * f) + 4}" text-anchor="end">${compact(top * f)}</text>`).join('')}
        <rect class="band" y="${T}" width="${step}" height="${H - T - B}" visibility="hidden"/>
        ${months.map((m, i) => `${series.map((s, k) => `<path class="bar ${s.key}" d="${bar(x0(i) + k * (w + 2), s.values[i])}"/>`).join('')}
          ${i % every === 0 ? `<text x="${L + step * (i + 0.5)}" y="${H - 8}" text-anchor="middle">${monthLabel(m).slice(0, 3)}</text>` : ''}`).join('')}
      </svg><div class="chart-tip hidden"></div>`;
    const svg = $('svg', box), tip = $('.chart-tip', box), band = $('.band', box);
    let at = months.length - 1;
    const show = (i) => {
      at = Math.max(0, Math.min(months.length - 1, i));
      band.setAttribute('x', L + step * at);
      band.setAttribute('visibility', 'visible');
      tip.innerHTML = `${monthLabel(months[at])}${series.map(s => `<br><span class="key ${s.key}"></span><strong>${fmt(s.values[at])}</strong> ${escapeHtml(s.label)}`).join('')}`;
      tip.classList.remove('hidden');
      const px = L + step * (at + 0.5);
      tip.style.left = `${Math.max(0, Math.min(W - tip.offsetWidth, px > W / 2 ? px - step / 2 - tip.offsetWidth - 6 : px + step / 2 + 6))}px`;
    };
    const hide = () => { tip.classList.add('hidden'); band.setAttribute('visibility', 'hidden'); };
    const point = (e) => show(Math.floor((e.clientX - svg.getBoundingClientRect().left - L) / step));
    svg.addEventListener('pointermove', point);
    svg.addEventListener('pointerdown', point);
    svg.addEventListener('pointerleave', hide);
    svg.addEventListener('focus', () => { if (svg.matches(':focus-visible')) show(at); });
    svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      show(at + (e.key === 'ArrowRight' ? 1 : -1));
    });
  }

  async function printReport() {
    const { p } = current;
    const entries = await api(`/api/reports/entries?from=${p.from}&to=${p.to}`);
    print(`Statement ${p.label}`, `
      <h1>Statement: ${p.label}</h1>
      <p>Prepared for ${escapeHtml(state.me.username)} on ${formatDate(todayStr())}</p>
      <dl class="report-summary">${summary()}</dl>
      <h2>Spending by category</h2>${categoryTable('expense')}
      <h2>Income by category</h2>${categoryTable('income')}
      ${p.months.length > 1 ? `<h2>Month by month</h2>${monthTable()}` : ''}
      <h2>All entries</h2>
      ${entries.length ? `<table><thead><tr><th>Date</th><th>Category</th><th>Note</th><th class="num">In</th><th class="num">Out</th></tr></thead><tbody>${entries.map(t => `
        <tr><td>${formatDate(t.txn_date)}</td><td>${escapeHtml(t.category)}</td><td>${escapeHtml(t.note || '')}</td><td class="num">${t.type === 'income' ? fmt(t.amount) : ''}</td><td class="num">${t.type === 'expense' ? fmt(t.amount) : ''}</td></tr>`).join('')}</tbody></table>` : '<p>None.</p>'}`);
  }

  $('#report-period').addEventListener('change', load);
  $('#report-category').addEventListener('change', draw);
  $('#print-report').addEventListener('click', printReport);
  const resize = new ResizeObserver(draw);
  resize.observe($('#report-chart'));

  window.App.views.reports = load;
})();
