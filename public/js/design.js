// Design templates. Loaded in <head> so the chosen one is in place before anything is drawn.
// Each template's styles are in /css/templates.css under [data-ui="<id>"]; "classic" is the plain style.css.
// The choice is kept per device, because a phone and a desktop often suit different layouts.
(() => {
  'use strict';
  const KEY = 'anovex-design', DEFAULT = 'classic';
  // sketch: small drawing for the picker, as [x, y, width, height, colour] on a 160 x 100 page
  const DESIGNS = [
    { id: 'classic', name: 'Classic', about: 'Navy and teal, white rounded cards, large balance panel.', best: 'A quick look at the month',
      sketch: [[0, 0, 160, 12, 'card'], [8, 18, 70, 42, 'panel'], [82, 18, 70, 42, 'card'], [8, 65, 70, 30, 'card'], [82, 65, 70, 30, 'card'], [14, 38, 40, 7, 'light'], [90, 44, 54, 2, 'in'], [90, 52, 54, 2, 'out']] },
    { id: 'workspace', name: 'Workspace', about: 'Slate and blue. Dark side menu, titled sections, striped tables.', best: 'Daily use on a computer, with loans and planning',
      sketch: [[0, 0, 34, 100, 'panel'], [5, 20, 24, 6, 'accent'], [5, 31, 18, 3, 'muted'], [5, 39, 20, 3, 'muted'], [5, 47, 16, 3, 'muted'], [40, 6, 114, 18, 'card'], [45, 12, 34, 6, 'ink'], [40, 29, 74, 36, 'card'], [118, 29, 36, 36, 'card'], [46, 46, 62, 2, 'in'], [46, 55, 62, 2, 'out'], [40, 70, 55, 26, 'card'], [99, 70, 55, 26, 'card']] },
    { id: 'focus', name: 'Focus', about: 'Violet and rose. One centred column, floating cards, pill-shaped rows.', best: 'Phones, and people who only record entries',
      sketch: [[50, 5, 60, 7, 'card'], [55, 21, 50, 10, 'ink'], [45, 38, 33, 14, 'tint'], [82, 38, 33, 14, 'card'], [45, 57, 70, 22, 'card'], [51, 66, 58, 2, 'in'], [51, 72, 58, 2, 'out'], [45, 84, 70, 12, 'card']] },
    { id: 'ledger', name: 'Ledger', about: 'Green account paper, serif headings, ruled tables, blue and red ink.', best: 'Going through records line by line',
      sketch: [[8, 8, 144, 1, 'ink'], [8, 16, 46, 8, 'ink'], [8, 28, 46, 1, 'ink'], [8, 30, 46, 1, 'ink'], [84, 22, 68, 2, 'in'], [84, 30, 68, 2, 'out'], [8, 44, 144, 1, 'ink'], [8, 54, 144, 1, 'line'], [8, 64, 144, 1, 'line'], [8, 74, 144, 1, 'line'], [8, 84, 144, 1, 'line'], [80, 44, 1, 50, 'line']] },
    { id: 'compact', name: 'Compact', about: 'Black and amber, always dark. Small type, dense grid tables.', best: 'Large screens and many entries',
      sketch: [[0, 0, 160, 8, 'card'], [4, 12, 34, 38, 'panel'], [41, 12, 76, 38, 'card'], [120, 12, 36, 38, 'card'], [47, 30, 64, 2, 'in'], [47, 38, 64, 2, 'out'], [4, 53, 74, 43, 'card'], [81, 53, 75, 43, 'card'], [85, 58, 67, 2, 'muted'], [85, 64, 67, 2, 'muted'], [85, 70, 67, 2, 'muted'], [85, 76, 67, 2, 'muted'], [85, 82, 67, 2, 'muted'], [85, 88, 67, 2, 'muted']] }
  ];
  const known = (id) => DESIGNS.some(d => d.id === id);
  const root = document.documentElement;
  const current = () => root.dataset.ui;

  // The phone's status bar takes the colour of the top bar
  const bars = [...document.querySelectorAll('meta[name=theme-color]')].map(m => [m, m.content]);
  function apply(id) {
    root.dataset.ui = known(id) ? id : DEFAULT;
    const colour = getComputedStyle(root).getPropertyValue('--bar').trim();
    bars.forEach(([m, original]) => { m.content = colour || original; });
  }
  function keep(id) {
    apply(id);
    try { localStorage.setItem(KEY, current()); } catch (e) { /* private browsing: lasts until the page closes */ }
    show();
  }
  let saved = DEFAULT;
  try { saved = localStorage.getItem(KEY); } catch (e) { /* storage is blocked */ }
  apply(saved);

  // ---------------- Picker (Account page) and comparison bar ----------------
  let list, bar, before;
  function show() {
    list.querySelectorAll('input').forEach(i => { i.checked = i.value === current(); });
    bar.querySelector('select').value = current();
  }
  function step(by) {
    const i = DESIGNS.findIndex(d => d.id === current());
    apply(DESIGNS[(i + by + DESIGNS.length) % DESIGNS.length].id);
    show();
  }
  function compare(on) {
    bar.classList.toggle('hidden', !on);
    document.body.classList.toggle('comparing', on);
  }

  document.addEventListener('DOMContentLoaded', () => {
    list = document.getElementById('design-list');
    bar = document.getElementById('design-bar');
    list.innerHTML = DESIGNS.map(d => `
      <label class="design-card">
        <input type="radio" name="design" value="${d.id}">
        <svg data-ui="${d.id}" viewBox="0 0 160 100" aria-hidden="true">${d.sketch.map(([x, y, w, h, c]) => `<rect class="sk-${c}" x="${x}" y="${y}" width="${w}" height="${h}" rx="${Math.min(w, h) > 5 && d.id !== 'compact' ? 2 : 0}"/>`).join('')}</svg>
        <span class="design-name">${d.name}</span>
        <span class="design-about">${d.about}</span>
        <span class="design-about"><strong>Best for:</strong> ${d.best}</span>
      </label>`).join('');
    list.addEventListener('change', (e) => { compare(false); keep(e.target.value); });

    const select = bar.querySelector('select');
    select.innerHTML = DESIGNS.map(d => `<option value="${d.id}">${d.name}</option>`).join('');
    select.addEventListener('change', () => apply(select.value));
    document.getElementById('design-prev').addEventListener('click', () => step(-1));
    document.getElementById('design-next').addEventListener('click', () => step(1));
    document.getElementById('design-compare').addEventListener('click', () => {
      if (!document.body.classList.contains('comparing')) before = current();
      compare(true);
      select.focus();
    });
    document.getElementById('design-keep').addEventListener('click', () => { keep(current()); compare(false); window.App.toast('Design saved on this device'); });
    document.getElementById('design-cancel').addEventListener('click', () => { apply(before); show(); compare(false); });
    show();
  });
})();
