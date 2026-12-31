// Import a bank statement (CSV) into Entries. The file is read in the browser.
(() => {
  'use strict';
  const { $, $$, api, fmt, toast, escapeHtml, formatDate, openModal, closeModals, state, refreshEntries } = window.App;
  let table = [], rows = [];

  function parseCsv(text) {
    text = text.replace(/^\uFEFF/, '');
    const head = text.slice(0, 2000);
    const sep = [',', ';', '\t'].sort((a, b) => head.split(b).length - head.split(a).length)[0];
    const out = [];
    let line = [], cell = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === sep) { line.push(cell); cell = ''; } else if (c === '\n') { line.push(cell); out.push(line); line = []; cell = ''; } else if (c !== '\r') cell += c;
    }
    if (cell || line.length) { line.push(cell); out.push(line); }
    return out.map(l => l.map(c => c.trim())).filter(l => l.some(Boolean));
  }

  // "1,234.50", "Rs 500", "(20.00)", "75.00 DR" -> number, or NaN when it is not an amount
  function parseAmount(s) {
    if (!s || !/\d/.test(s)) return NaN;
    const negative = /^\(.*\)$/.test(s) || /-/.test(s) || /\bDR\b/i.test(s);
    const n = parseFloat(s.replace(/^\D*?(?=[\d.])/, '').replace(/,/g, ''));
    return negative ? -n : n;
  }
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  function parseDate(s, order) {
    if (!s) return null;
    const iso = (y, m, d) => {
      y = Number(y); if (y < 100) y += 2000;
      const t = new Date(Date.UTC(y, m - 1, d));
      return t.getUTCMonth() === m - 1 && t.getUTCDate() === Number(d) && y > 1990 && y < 2100 ? t.toISOString().slice(0, 10) : null;
    };
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (m) return iso(m[1], m[2], m[3]);
    m = s.match(/^(\d{1,2})[-\s/.]([A-Za-z]{3})[a-z]*[-\s/.,]+(\d{2,4})/);
    if (m && MONTHS.includes(m[2].toLowerCase())) return iso(m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, m[1]);
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
    if (m) return order === 'mdy' ? iso(m[3], m[1], m[2]) : iso(m[3], m[2], m[1]);
    return null;
  }

  $('#open-import').addEventListener('click', () => {
    $('#import-file').value = '';
    $('#import-setup').classList.add('hidden');
    $('#import-error').classList.add('hidden');
    openModal('#import-modal', '#import-file');
  });
  const fail = (msg) => { $('#import-error').textContent = msg; $('#import-error').classList.toggle('hidden', !msg); };

  $('#import-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    fail('');
    $('#import-setup').classList.add('hidden');
    if (!file) return;
    if (file.size > 3e6) { fail('That file is too large. Export a shorter period from your bank.'); return; }
    table = parseCsv(await file.text());
    // Banks often put account details above the real headings
    const start = table.findIndex(l => l.some(c => /date/i.test(c)) && l.length > 2);
    if (start > 0) table = table.slice(start);
    const width = Math.max(0, ...table.map(l => l.length));
    if (table.length < 2 || width < 2) { fail('No rows found. Save the statement as CSV and try again.'); return; }
    const head = table[0];
    const find = (re) => head.findIndex(h => re.test(h));
    const options = Array.from({ length: width }, (_, i) => `<option value="${i}">${escapeHtml(head[i] || `Column ${i + 1}`)}</option>`).join('');
    const out = find(/debit|withdraw|paid out|money out/i), inn = find(/credit|deposit|paid in|money in/i);
    const set = (id, none, value) => { $(id).innerHTML = (none ? `<option value="">${none}</option>` : '') + options; $(id).value = value < 0 ? '' : value; if (!none && value < 0) $(id).value = 0; };
    set('#imp-date', '', find(/date/i));
    set('#imp-note', 'None', find(/desc|detail|narrat|particular|memo|payee|reference/i));
    set('#imp-out', '', out >= 0 ? out : find(/amount|value/i));
    set('#imp-in', 'Same column', out >= 0 ? inn : -1);
    // A second number above 12 means month comes first
    const dates = table.slice(1).map(l => l[Number($('#imp-date').value)] || '');
    $('#imp-order').value = dates.some(d => /^\d{1,2}[/.-](1[3-9]|2\d|3[01])[/.-]/.test(d)) ? 'mdy' : 'dmy';
    const cats = (type) => state.categories.filter(c => c.type === type).map(c => `<option value="${escapeHtml(c.name)}">${window.Icons.category(c.name, type)[0]} ${escapeHtml(c.name)}</option>`).join('');
    $('#imp-cat-out').innerHTML = cats('expense'); $('#imp-cat-out').value = 'Other Expense';
    $('#imp-cat-in').innerHTML = cats('income'); $('#imp-cat-in').value = 'Other Income';
    $('#imp-account').innerHTML = '<option value="">None</option>' + state.accounts.map(a => `<option value="${a.id}">${escapeHtml(a.name)}</option>`).join('');
    $('#import-setup').classList.remove('hidden');
    preview();
  });
  $('#import-columns').addEventListener('change', () => preview());

  let turn = 0;
  async function preview() {
    const mine = ++turn;
    rows = []; // never leave the previous file's rows ready to import
    $('#import-preview').innerHTML = '';
    count();
    const col = (id) => ($(id).value === '' ? -1 : Number($(id).value));
    const d = col('#imp-date'), n = col('#imp-note'), o = col('#imp-out'), i = col('#imp-in');
    $('#imp-sign-field').classList.toggle('hidden', i >= 0);
    const flip = $('#imp-sign').value === 'plus' ? -1 : 1;
    let skipped = 0;
    const found = [];
    table.forEach((l, index) => {
      const date = parseDate(l[d], $('#imp-order').value);
      let value = parseAmount(l[o]);
      if (i >= 0) {
        const credit = parseAmount(l[i]);
        value = credit ? Math.abs(credit) : value ? -Math.abs(value) : NaN;
      } else value *= flip;
      if (!date || !value) { if (index) skipped++; return; }
      found.push({ txn_date: date, type: value < 0 ? 'expense' : 'income', amount: Math.round(Math.abs(value) * 100) / 100, note: (n >= 0 && l[n]) || '' });
    });
    fail('');
    const show = (html) => { $('#import-preview').innerHTML = html; count(); };
    if (!found.length) { show(''); fail('No entries could be read. Check the columns above.'); return; }
    if (found.length > 2000) { show(''); fail('That is more than 2,000 entries. Export a shorter period from your bank.'); return; }
    let checks;
    try { checks = await api('/api/import/check', { method: 'POST', body: { rows: found } }); } catch (err) { show(''); fail(err.message); return; }
    if (mine !== turn) return; // the columns changed while this was loading
    rows = found.map((r, k) => ({ ...r, ...checks[k], use: !checks[k].duplicate }));
    const dups = rows.filter(r => r.duplicate).length;
    show(`<p class="hint">${rows.length} entries found${dups ? `, ${dups} already recorded and left unticked` : ''}${skipped ? `, ${skipped} ${skipped === 1 ? 'line' : 'lines'} skipped without a date or amount` : ''}.</p>
      <div class="table-wrap import-rows"><table><thead><tr><th>Add</th><th>Date</th><th>Description</th><th class="num">Amount</th></tr></thead><tbody>${rows.map((r, k) => `
        <tr><td><input type="checkbox" data-row="${k}" ${r.use ? 'checked' : ''} aria-label="Add ${escapeHtml(r.note || r.type)}"></td><td>${formatDate(r.txn_date)}</td>
        <td>${escapeHtml(r.note)}${r.category ? `<small>${escapeHtml(r.category)}</small>` : ''}${r.duplicate ? '<small>Already recorded</small>' : ''}</td><td class="num">${r.type === 'income' ? '+' : '−'} ${fmt(r.amount)}</td></tr>`).join('')}</tbody></table></div>`);
  }
  function count() {
    const k = rows.filter(r => r.use).length;
    $('#import-go').textContent = k ? `Import ${k} ${k === 1 ? 'entry' : 'entries'}` : 'Nothing to import';
    $('#import-go').disabled = !k;
  }
  $('#import-preview').addEventListener('change', (e) => {
    if (e.target.dataset.row) { rows[e.target.dataset.row].use = e.target.checked; count(); }
  });
  $('#import-go').addEventListener('click', async () => {
    const chosen = rows.filter(r => r.use).map(r => ({
      type: r.type, txn_date: r.txn_date, amount: r.amount, note: r.note, category: r.category || $(r.type === 'income' ? '#imp-cat-in' : '#imp-cat-out').value
    }));
    $('#import-go').disabled = true;
    try {
      const r = await api('/api/import', { method: 'POST', body: { rows: chosen, account_id: $('#imp-account').value || null } });
      closeModals();
      toast(`${r.added} ${r.added === 1 ? 'entry' : 'entries'} imported`);
      $('#txn-month-filter').value = chosen.map(c => c.txn_date).sort().pop().slice(0, 7); // show the newest month imported
      refreshEntries();
    } catch (err) { fail(err.message); $('#import-go').disabled = false; }
  });
})();
