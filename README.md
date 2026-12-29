# Anovex Finance

*Your Money. Your Story.* A product of Anovex Technologies (anovexfinance.com).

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
- **Multiple people, fully separate** — each person logs in with their own
  username and password and only ever sees their own entries and loans.
  The admin (first account) adds people from the Account page and hands over
  a temporary password; the person must choose their own at first login.
  There is no public sign-up. The admin can reset a password or disable a
  person (their data is kept).
- **Plan** — monthly budgets with warnings, accounts (cash, bank, card) with
  transfers, recurring entries that add themselves, and savings goals.
- **Reports** — compare months and years, follow one category, export CSV
  files that open in Excel, and print or save statements as PDF.
- **Loans in both directions** — money you lend and money you owe, with due
  dates, monthly instalments, overdue amounts, printable statements and
  WhatsApp reminders. Interest payments can be added to your income or
  expenses automatically.
- **Bank statement import** — from CSV, with entries you already have left out.
- **Receipt photos** on entries, and your own categories.
- **Payment reminders** — notifications on phone or computer 3 days before a
  payment, on the day, and weekly while it is late. These need the site to run
  on HTTPS; on iPhone, add the app to the Home Screen first.
- **Five designs** — Classic, Workspace, Focus, Ledger and Compact, each with its
  own colours, tables and cards. Chosen per device on the Account page, with a bar to compare them while using the app.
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
├── lib/                 Dates, payment plans, recurring entries, notifications
├── routes/              Loans, planning, reports and import routes
├── test/                Automated tests: npm test
├── scripts/
│   └── set-password.js  Generates the login password hash
├── public/               Static frontend (served directly, no build)
│   ├── index.html
│   ├── css/brand.css     Colour scheme (light and dark)
│   ├── css/style.css     Layout and components
│   ├── css/templates.css The other designs
│   ├── js/design.js      List of designs and the picker
│   ├── brand/            Logo and symbol, light and dark versions
│   ├── js/brand.js       App name, company, domain, tagline
│   ├── js/app.js
│   ├── manifest.json
│   ├── sw.js
│   └── icons/
├── .env.example
└── DEPLOY.md
```

## Tests

`npm test` starts the server on temporary databases and checks the loan maths,
budgets, recurring entries, import, privacy between users, and upgrading an
older database. Your own data is not touched.

## Multi-user notes

- **First run / upgrading from the single-user version:** on start, the app
  creates an `admin` account using the existing `APP_PASSWORD_HASH` from
  `.env` (so your old password still works), and assigns all existing
  entries and loans to it. Set `ADMIN_USERNAME` in `.env` to use a name other
  than `admin`. Back up `data/ledger.db` before upgrading.
- **Adding someone:** log in as admin, open Account, "Add person". Copy the
  temporary password shown (it is displayed once).
- **Forgotten password:** admin uses "Reset password" next to the person.
  If the admin forgets their own, run on the server:
  `node scripts/reset-user-password.js admin "new-password-8+chars"`
