# Smart Finance handoff

Updated 2026-12-28. This copy is on `main` so a default clone finds it.

**Continue on branch `feature/transaction-filters-handoff`.** That branch has the transaction filters and the same handoff. Latest handoff commit on that branch: `5ada7624257c81fb16ba5ce58a587cc14189229b`.

Clone:

```
git clone --branch feature/transaction-filters-handoff https://github.com/kssajmal786-boop/kanakku.git
```

Do not implement the next phase on `main` and forget the filter files. They are not on `main` yet.

## Already done on the feature branch

Transaction-view filters only. No stored records or schema changes.

- Inclusive From/To dates, Clear dates, and a Refund chip.
- Source chips kept, including Gmail + SMS.
- Refund = type `refund`, category `refund`, or SMS metadata `refund` / `reversal`.
- `frontend/js/services/transactionFilters.js`
- `frontend/tests/transactionFilters.test.mjs` — **6 passed, 0 failed** on 2026-12-28 (`node --test frontend/tests/transactionFilters.test.mjs`).

Not run: browser, mobile, production build, backend tests, Gmail, SMS, Android. Do not treat older "184 backend tests" or a local Phase 1b snapshot as verified on GitHub.

## Audit (code read, not executed)

Keep this architecture.

- Frontend vanilla JS PWA in `frontend/`. Hash router. Dexie IndexedDB. Ledger amounts are **paise**. UI uses rupees via `transactionsAdapter.js`.
- `frontend/server.js` port 3000, proxies API routes to port 3001.
- Backend `backend/` Express + TypeScript: Google OAuth, Gmail, SMS, Gemini. It does not store the ledger.
- Android: `android-sms-companion/`.
- Pages present: dashboard, chat, transactions, reports, statements, gmail, settings.
- IndexedDB version 3: transactions, profile, syncMeta, statements, statementData, cashPools, chatConversations, chatMessages. DB name `cashflow_db_user_<userId>`.
- Sign-in required (Google or email via backend). No on-device guest. Session needs sessionStorage tokens and a user name. Without the backend, onboarding cannot finish.

Not built: monthly plan (income, fixed costs, planned savings, disposable), category limits, 75/100 and pace warnings, upcoming payments, loans/EMI, shopping lists. Gmail, SMS, manual entry, reports, PDF, OCR, and chat exist as code and are unverified.

## Next build

**Budgets and upcoming expenses** on `feature/transaction-filters-handoff`. Stop before loans. Push an updated `HANDOFF.md` onto that branch when done.

- Disposable = income − fixed costs − planned savings. Unset plan stays "not set". Never show sample money as real data.
- Category totals from this month's real expenses. Warn at 75% and 100% only for a saved limit. Warn when spending runs ahead of the disposable pace.
- Upcoming: title, amount, category, due date, frequency weekly/monthly/yearly/once, reminder days, pause, edit, soft-delete, mark paid. Mark paid must not create a second expense.
- Suggest repeated merchants; do not re-suggest dismissed or already added ones.
- New IndexedDB version 4 only for `budgetPlan` and `upcomingPayments`. Do not change transaction rows or server SQL.
- Pure math in `frontend/js/services/budgetEngine.js` with `frontend/tests/budgetEngine.test.mjs`.
- Wire `frontend/js/pages/budgets.js` through `router.js`, `app.js`, and `nav.budgets` in `frontend/i18n/en.js` and `ta.js`. Keep ~390px from horizontal overflow (bottom nav is already 6 items).
- Optional: "Continue on this device" in onboarding so the app opens with no backend. Do not mark Gmail connected.

Verify: both node test files, then the transactions page and budgets page (empty plan, math, pause, mark paid, narrow width). Existing transactions must stay unchanged.

## Later, not this phase

Multiple Gmail accounts and SMS, unified duplicate transactions, loans, shopping/bills, dashboard and assistant using the new numbers, then deploy checks in `DEPLOY_VERCEL.md` and `DEPLOY_FIREBASE.md`.

## Agreement

Preserve data and working features. Reuse this UI. No fake financial figures. After budgets, update the handoff, push it, and wait before loans.
