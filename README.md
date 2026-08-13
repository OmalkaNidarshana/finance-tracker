# Ledger — Personal Finance Tracker

A simple, self-hosted app for tracking monthly income and expenses, and
calculating simple interest on money you've lent out. Installable as a PWA
on your phone (works like a native app) and usable as a regular web app on
desktop. One Node.js process, one SQLite file — nothing else to configure.

## Features

- **Monthly income & expenses** — log entries by category, see totals and a
  category breakdown for any month, browse/filter/edit/delete past entries.
- **Money lent out, with interest** — record a loan (borrower, principal,
  annual interest rate), the app tracks simple interest accruing day by day.
  Log partial repayments — they're applied to interest first, then
  principal, the way an informal loan is normally settled. Loans marked
  fully repaid automatically move to "Settled".
- **Single password login** — no accounts/signup, just one password for
  the whole app (this is a personal tool, not multi-tenant software).
- **Installable PWA** — "Add to Home Screen" on iOS/Android for a full-screen,
  app-like experience with offline caching of the shell.

## Run it locally

```bash
npm install
cp .env.example .env
node scripts/set-password.js "yourPassword"     # copy the printed hash into .env
# also set SESSION_SECRET in .env to any long random string
node server.js
```

Visit `http://localhost:3000`.

## Deploying to AWS Lightsail

See [DEPLOY.md](./DEPLOY.md) for a full step-by-step guide (roughly 15
minutes, $5/month instance, systemd + Nginx, optional free HTTPS via
Let's Encrypt).

## Tech stack

- **Backend:** Node.js + Express, `better-sqlite3` (file-based DB, zero setup)
- **Auth:** single hashed password, signed session cookie
- **Frontend:** vanilla HTML/CSS/JS (no build step, no framework) + a PWA
  manifest and service worker for installability and offline shell caching
- **Interest model:** simple interest (`principal × rate × time`), repayments
  applied interest-first then principal

## Project structure

```
finance-tracker/
├── server.js           Express app + all API routes
├── db.js                SQLite schema and connection
├── interest.js          Simple-interest calculation logic
├── scripts/
│   └── set-password.js  Generates the login password hash
├── public/               Static frontend (served directly, no build)
│   ├── index.html
│   ├── css/style.css
│   ├── js/app.js
│   ├── manifest.json
│   ├── sw.js
│   └── icons/
├── .env.example
└── DEPLOY.md
```
