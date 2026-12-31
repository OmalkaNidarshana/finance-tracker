// Emoji tiles: which emoji and colour stand for each category, account, goal and person.
// Colours are the --h-* values in /css/brand.css. Loads before app.js.
(() => {
  'use strict';
  // The standard categories (see db.js)
  const CATEGORIES = {
    'Salary': ['💼', 'green'], 'Business': ['🏪', 'blue'], 'Interest Received': ['📈', 'teal'], 'Other Income': ['💰', 'yellow'],
    'Food & Groceries': ['🛒', 'green'], 'Rent/Mortgage': ['🏠', 'blue'], 'Utilities': ['💡', 'yellow'], 'Transport': ['🚗', 'red'],
    'Health': ['💊', 'pink'], 'Entertainment': ['🎬', 'violet'], 'Education': ['🎓', 'blue'], 'Shopping': ['🛍️', 'pink'],
    'Interest Paid': ['🏦', 'orange'], 'Other Expense': ['📦', 'orange']
  };
  // Your own categories and savings goals: the first word that fits decides
  const WORDS = [
    [/\b(gym|fitness|sports?|yoga|cricket)/i, '🏋️', 'orange'], [/\b(pets?|dogs?|cats?|vet)\b/i, '🐾', 'orange'],
    [/\b(coffee|tea|cafe)\b/i, '☕', 'orange'], [/\b(restaurants?|dining|eating|lunch|dinner|takeaway)/i, '🍽️', 'red'], [/\b(food|grocer)/i, '🛒', 'green'],
    [/\b(trips?|travel|holidays?|vacation|flights?|tours?)/i, '✈️', 'blue'], [/\b(fuel|petrol|diesel)/i, '⛽', 'red'],
    [/\b(motor)?(bikes?|cycle)\b/i, '🏍️', 'red'], [/\b(cars?|vehicles?|van)\b/i, '🚗', 'red'], [/\b(bus|train|taxi)\b/i, '🚌', 'yellow'],
    [/\b(phones?|mobile|iphone)/i, '📱', 'violet'], [/\b(internet|wifi|broadband)/i, '🌐', 'blue'], [/\b(laptop|computer|software|pc)\b/i, '💻', 'blue'],
    [/\b(water)\b/i, '💧', 'blue'], [/\b(electric|power)/i, '💡', 'yellow'],
    [/\b(weddings?|engagement|ring)\b/i, '💍', 'pink'], [/\b(baby|kids?|child|children)\b/i, '🧸', 'pink'], [/\b(gifts?|birthday|presents?)/i, '🎁', 'pink'],
    [/\b(donat|charity|temple|church|mosque)/i, '🙏', 'violet'], [/\b(insurance|emergency)/i, '🛟', 'red'], [/\b(tax)/i, '🧾', 'yellow'],
    [/\b(house|home|land|rent)\b/i, '🏠', 'blue'], [/\b(garden|farm|plants?)/i, '🌱', 'green'], [/\b(clothes|clothing|fashion|shoes)/i, '👕', 'pink'],
    [/\b(hair|beauty|salon)/i, '💇', 'pink'], [/\b(doctor|medic|dental|hospital)/i, '💊', 'pink'], [/\b(books?|school|course|tuition|university)/i, '📚', 'blue'],
    [/\b(music|movies?|games?|netflix)/i, '🎮', 'violet'], [/\b(subscriptions?)/i, '🔁', 'violet'], [/\b(invest|shares|stocks|dividend)/i, '📈', 'teal'],
    [/\b(freelanc|consult)/i, '🧑‍💻', 'teal'], [/\b(bonus)/i, '🎉', 'yellow'], [/\b(repairs?|maintenance)/i, '🔧', 'orange']
  ];
  const KINDS = { cash: ['💵', 'green'], bank: ['🏦', 'blue'], card: ['💳', 'violet'] };
  const HUES = ['blue', 'orange', 'teal', 'pink', 'violet', 'green'];

  const guess = (name, fallback) => {
    const hit = WORDS.find(([word]) => word.test(name));
    return hit ? hit.slice(1) : fallback;
  };
  const category = (name, type) => (Object.hasOwn(CATEGORIES, name) ? CATEGORIES[name] : guess(name, type === 'income' ? ['💰', 'yellow'] : ['🏷️', 'teal']));
  const goal = (name) => guess(name, ['🎯', 'teal']);
  const account = (kind) => KINDS[kind] || KINDS.bank;

  // Decoration only: the name is always written beside it, so screen readers skip it
  const tile = ([emoji, hue], extra = '') => `<span class="emo h-${hue} ${extra}" aria-hidden="true">${emoji}</span>`;
  const empty = (emoji, text) => `<p class="empty"><span class="empty-emo" aria-hidden="true">${emoji}</span>${text}</p>`;
  // Initials for a person; the same name always has the same colour. Letters and digits only, so safe as HTML.
  function avatar(name) {
    const letters = String(name).split(/\s+/).map((w) => (w.match(/[\p{L}\p{N}]/u) || [''])[0]).join('');
    const sum = [...String(name)].reduce((s, c) => s + c.codePointAt(0), 0);
    return tile([[...letters].slice(0, 2).join('').toUpperCase() || '🧑', HUES[sum % HUES.length]], 'avatar');
  }
  // One coloured figure. label, value and note are HTML: escape names before passing them in.
  const stat = (icon, label, value, note = '') => `<div class="stat h-${icon[1]}">${tile(icon)}<div><dt>${label}</dt><dd>${value}</dd>${note ? `<p>${note}</p>` : ''}</div></div>`;

  window.Icons = { category, goal, account, tile, avatar, empty, stat };
})();
