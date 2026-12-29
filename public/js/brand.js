// Brand details used across the app. Colours live in /css/brand.css.
// Browsers and search engines read index.html (<head>) and manifest.json before any
// script runs, so if a name changes here, change it in those two files as well.
window.BRAND = {
  name: 'Anovex Finance',
  shortName: 'Anovex Fin',
  company: 'Anovex Technologies',
  companyAbout: 'AI-powered enterprise solutions: ERP, GovTech, automation and analytics',
  companySite: 'anovextechnologies.com',
  companyUrl: 'http://anovextechnologies.com', // switch to https once the site has a valid certificate
  companyEmail: 'info@anovextechnologies.net',
  companyMailto: 'mailto:info@anovextechnologies.net',
  domain: 'anovexfinance.com',
  tagline: 'Your Money. Your Story.'
};

// Fill <span data-brand="company"> and similar placeholders, plus the copyright year.
document.querySelectorAll('[data-brand]').forEach((el) => { el.textContent = window.BRAND[el.dataset.brand]; });
document.querySelectorAll('[data-href]').forEach((el) => { el.href = window.BRAND[el.dataset.href]; });
document.querySelectorAll('[data-year]').forEach((el) => { el.textContent = new Date().getFullYear(); });
