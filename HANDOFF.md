# Smart Finance handoff

## Financial calendar, Safe-to-Spend and Spending Insights

- Added Financial Calendar with month/week views, upcoming and past payments, manual events, reminders, payment status and recurring-payment suggestions. Existing budgets, subscriptions and loan schedules supply commitments. Suggestions require confirmation.
- Added the dashboard Safe-to-Spend estimate, planning settings, savings goals, spending alerts and an affordability checker. Recorded spending and scheduled commitments are accounted for separately. A manually confirmed balance is used only for its date and matching ledger snapshot. Without one, the result is labelled a budget estimate.
- Added Spending Insights with interactive summaries, historical comparisons, spending patterns, Money Leaks, recommendations and a transparent behaviour score. The score is not a credit rating.
- Extended the local Dexie database to version 8 with `calendarItems` for income plans and reminders. Existing payment and budget stores remain in use. Planning preferences and goals use the existing preferences store.
- Connected the existing assistant to local planning and insight answers. New page content currently uses mostly English, with navigation labels also available in Tamil.
- Reminders are delivered in the app when the relevant dashboard or calendar is opened. Scheduled entries are shown separately from delivered reminders. Background or push delivery is not implemented.
- The pasted task ends midway through the AI integration section. The assistant integration covers the visible requirements. Live account sync, browser layout and deployment remain unverified.
- `npm run test:frontend` passed all 49 tests, including planning calculations, calendar entry and payment linking, and insights rendering. `npm run build` passed and refreshed the static assets.
- Follow-up work includes verifying the new screens on real devices, testing with existing user data and live sync, and completing the remaining assistant requirements if the rest of the truncated prompt becomes available. Changes are local and have not been deployed.

---

## Partial multi-account transaction work

- The local importer accepts Gmail account identifiers, scopes imported IDs by account, and retains source records when matching transactions are linked.
- Possible duplicates appear in an optional, collapsed Transactions section. Imports do not prompt whether a purchase happened. Gmail and SMS sync summaries track flagged matches.
- The frontend supports displaying a Gmail account email when the source supplies one.
- The actual multiple-account connection flow, account-specific Gmail sync, Settings account management and database migration remain unimplemented. Account identifiers must still be supplied by the backend integration.
- OAuth, token management and security-focused work were not performed.
- All 44 frontend tests passed with synthetic data. Static assets were regenerated. Live Gmail integration was not tested.

---

## Update 2026-12-30 — transaction details and simpler navigation

- Gmail and SMS parsing now copies explicitly named payees and senders from the alert. It ignores balances when extracting amounts and skips messages with conflicting amounts or unsupported direction. Optional model output is checked against the original email.
- Imported transactions without a supported name show “Sender not provided” or “Payee not provided”. Older inferred names are hidden until a matching alert is re-synced. Matching, unedited single-source records can refresh their labels without changing their amounts. Manually edited and multi-source records are preserved.
- Automatic imports no longer ask the user to decide whether a payment happened. Unclear records and possible duplicates stay out of the ledger. SMS alerts are acknowledged only after they are saved or matched. Unresolved relay records remain pending.
- The dashboard highlights the monthly balance, spending today and salary. Mobile navigation has Dashboard, Transactions, Budgets and More. The More menu includes the other pages and receipt scanning. Transaction date and source filters are collapsed by default.
- `npm run build`, `npm run test:frontend` (43 tests), and the full backend suite (221 tests) passed with synthetic data. Generated static assets and backend output were refreshed.

### Verification still needed

- Live Gmail and Android SMS sync have not been tested with the owner's accounts. Re-sync the relevant Gmail date range to refresh eligible older labels. Existing amounts and dates are not automatically corrected.
- If a bank omits a payee or uses an unsupported format, the app leaves the name unknown. Obtain a redacted example of the original alert to extend the parser and add a regression test.
- Old SMS relay records without the new source facts remain pending. A fresh paste of the original alert can be parsed. Check live deployment status and browser layout after publishing.

---

## Bank-only Gmail transaction imports

- Gmail transaction discovery now searches the existing list of bank domains. Payment apps and card networks are excluded unless the sender is a listed bank.
- Normal sync and date-range search check the sender metadata and require a completed money movement, transaction context and a monetary amount before extraction. Statements, offers, reminders, pending payments and balance-only alerts are skipped.
- This uses the email's From address for source classification. It cannot guarantee the message's origin or recognize banks outside the list. Existing imported transactions are unchanged and may still need manual review.
- Synthetic tests cover bank alerts and non-bank messages. Live Gmail sync with the user's bank has not been verified. If legitimate alerts are missing, collect a redacted example to refine the supported formats.

---

## Automatic subscription deductions

- Gmail and SMS transaction parsing recognizes subscription services and explicit membership or recurring charges before broad spending categories.
- Imported subscription expenses reduce the recorded balance through the existing ledger. Existing imported charges are categorized on dashboard load.
- A uniquely matching scheduled subscription is marked paid and linked to the imported expense. Matching requires the same currency, amount, service and a date within five days in the same month. Ambiguous matches remain unlinked.
- The dashboard shows the last linked charge and next due date. Refunds, credits, transfers and uncertain imports are not automatically linked as subscription expenses.
- This accounting runs after the existing Gmail or SMS sync. It does not initiate bank payments or guarantee background retrieval when the app is closed.
- The build, 42 frontend tests and 37 tests across four backend parser suites passed using synthetic data. Live Gmail and Android SMS sync remain unverified.

---

## Simplified dashboard

- The dashboard now prioritizes spending today, salary received this month and the recorded monthly balance. The daily limit appears below these cards, followed by subscriptions, loans and the shopping calculator.
- Salary totals use income transactions categorized as salary. The monthly balance includes all recorded income and expenses. Other income is shown alongside salary when present.
- The daily guide uses received income, recorded expenses, scheduled bills and planned savings. Paid bills linked to recorded expenses are counted once. Unlinked scheduled payments remain reserved, so link them in Budgets when possible.
- Subscriptions show scheduled payments and recent charges categorized as subscriptions. Dashboard shortcuts open prefilled salary, expense and subscription forms without saving automatically.
- Additional charts, recent activity and financial signals remain available under More financial details. The layout supports English and Tamil and adapts to narrow screens.
- `npm run test:frontend` passed 40 tests and `npm run build` passed. Live device behavior and real account integrations still need separate verification.

---

## Update 2026-12-28 — receipt verification

- Improved receipt total extraction to prefer explicitly labelled final amounts and leave unclear totals blank for review. Both receipt entry and shopping review use the same logic.
- Receipt dates now validate calendar dates without timezone shifts or rollover. Image preprocessing applies the intended contrast multiplier.
- Added synthetic receipt tests in `frontend/tests/receiptOcr.test.mjs` and a synthetic dashboard browser fixture at `frontend/tests/browser/overview.html`. To view it locally, run `python -m http.server 8765 --bind 127.0.0.1 --directory frontend` from the repository root and open `http://127.0.0.1:8765/tests/browser/overview.html`. It loads the same Dexie CDN dependency as the app.
- `npm run build` and all 36 frontend tests passed, including the synthetic receipt and shopping tests. Static output was regenerated.
- The in-app browser could not reach the local server and the sandboxed Edge launch failed, so visual layout and real-image OCR remain unverified. The fixture is excluded from static builds.
- Multiple Gmail accounts, live Android/Gmail verification and the requested security review remain incomplete. No live accounts or devices were used.

---

## Update 2026-12-28 — dashboard, assistant and import review

### Implemented

- The dashboard now shows monthly recorded income and expenses, net cash flow, planned savings, remaining budget, daily estimate, upcoming bills, category spending, six months of spending, loans and recent transactions. Financial signals remain available in a collapsible section.
- The existing chat answers common budget, spending, bill, loan and savings questions from the same local calculations in English, Tamil and Tanglish. Other requests continue through the existing assistant. Creating an assistant transaction now asks for confirmation.
- Imported Gmail and SMS records can be matched locally using source IDs and transaction references. Possible matches go to a review queue on the Transactions page, where users can merge or keep them separate. Matching amounts alone do not merge records.
- Gmail has an optional deferred-matching response for the updated client. Existing clients retain their previous behavior. SMS is acknowledged after the local import or review queue is saved.
- Added `npm run test:frontend` to run all frontend tests on Windows and other platforms.

### Files and data

- Main changes are `frontend/js/services/financialOverview.js`, `financialAnswers.js`, `transactionReview.js`, `chatService.js`, `aiActionHandler.js`, `gmailSync.js`, `smsSync.js`, and the dashboard and transactions pages.
- Updated translations, styles, `backend/src/routes/gmail.routes.ts`, `backend/src/services/gmail.service.ts`, and generated static output.
- IndexedDB version 7 adds `transactionReviews`. Existing ledger, budget, loan, shopping and chat records remain in place.

### Verification and limits

- `npm run build` passed. `npm run test:frontend` passed 33 tests, including simulated dashboard and review flows and a version 6 to 7 upgrade.
- Seven backend financial parser, normalization, matching and date-range suites passed 88 tests.
- Cash flow and planned savings are shown separately. The app does not track an actual savings-account balance. Loan interest and daily spending are estimates.
- Live Gmail, Android SMS, camera OCR, browser layouts and deployed integrations remain unverified. Android build was not run because Gradle is unavailable in this environment.
- Multiple independently connected Gmail accounts remain unfinished. The existing integration still supports its previous connection flow. The requested security review was not performed.

### Remaining work

- Complete the multiple-account integration and verify individual and all-account syncing with real accounts, including partial failures and migration of existing connections.
- Verify Android companion sync on a device and exercise live Gmail/SMS matching, OCR and deployment. Confirm that imported records and review choices persist across retries.
- Complete the outstanding final review and deployment checks before treating the full master brief as complete.

---

## Update 2026-12-28 — shopping and bill review

### Implemented

- Added a shopping calculator with a saved budget, editable quantities and prices, live totals, and 75%, 90%, 100% and excess warnings.
- Added bill-photo OCR review using the existing local receipt engine. Users can edit items, subtotal, discount, tax and final total before confirming.
- Checkout saves a shopping session and one expense together. It can link an existing matching expense. Bill numbers and OCR fingerprints help identify duplicates, and uncertain matches require a choice.
- The existing receipt entry point now uses the same duplicate checks. Completed shopping sessions remain available in history.

### Data and files

- IndexedDB version 6 adds `shoppingSessions`. Existing ledger, loan and budget records are preserved.
- Main files are `frontend/js/pages/shopping.js`, `frontend/js/services/shoppingEngine.js`, `shoppingStore.js`, `receiptOcr.js` integration in `app.js`, and `db.js`. Navigation, translations, styles and generated static files were updated.
- Tests are `frontend/tests/shoppingEngine.test.mjs` and `shoppingScreen.test.mjs`.

### Verification and limits

- The build and focused tests passed. The screen test uses jsdom, in-memory IndexedDB and a stubbed OCR engine.
- Real bill photos, OCR accuracy, camera behavior and browser layout remain unverified. OCR fields are suggestions and must be reviewed. Images are not retained.
- Duplicate detection uses bill numbers, OCR fingerprints and possible merchant/date/amount matches. Uncertain matches require user confirmation.

### Next

The next major phase is dashboard and assistant improvements. Live integrations, uncertain transaction matching and broader validation remain open. Review this phase with the owner before proceeding.

---

## Update 2026-12-28 — loan management

### Implemented

- Added a Loans page with add, edit, view and archive actions, accessible from the dashboard and desktop sidebar.
- Added fixed-rate reducing-balance and interest-only estimates, a payment estimator, principal/interest schedules, and extra-payment comparisons showing estimated interest and time saved.
- Added input validation, explanations of loan terms, and English and Tamil labels. Estimates exclude fees, changing rates and irregular dates.
- Loan plans are stored locally. They do not create ledger transactions or budget schedules automatically.

### Data and files

- IndexedDB version 5 adds the `loans` store. Existing ledger and budget data are unchanged.
- Main files are `frontend/js/pages/loans.js`, `frontend/js/services/loanEngine.js`, `loanStore.js` and `db.js`, plus navigation, translations and styles.
- Tests are in `frontend/tests/loanEngine.test.mjs` and `loanScreen.test.mjs`. Static output was regenerated.

### Verification and remaining work

- Eight focused loan tests passed, including the version 4 to 5 upgrade and a simulated screen flow. The screen test uses jsdom and in-memory IndexedDB.
- Real-browser layout and lender-specific calculations remain unverified. Interest-only principal is due on the last scheduled date within the original term. Other rate methods are not supported.
- Next phase is shopping and bill review. Dashboard and assistant improvements, live integrations, uncertain transaction matching and broader validation remain open. Review this phase with the owner before proceeding.

---

## Update 2026-12-28 — budgets and upcoming expenses

The full GitHub branch was cloned locally and the next budgeting phase was implemented. Earlier notes below describe the previous pass.

### Implemented

- Added a Budgets page, reachable from the dashboard and desktop sidebar, with monthly income, savings, category limits, disposable income, remaining budget and estimated daily spending.
- Added weekly, monthly, yearly and one-time expense schedules, reminders in the page, pause/resume, editing, removal and paid history.
- Paid schedules can link to an existing same-amount expense in the same month. Linking avoids double-counting in the remaining budget and never inserts a ledger transaction.
- Added optional recurring suggestions based on recorded expenses, with review and dismissal.
- Added English and Tamil labels and responsive styling.

### Data and files

- IndexedDB version 4 adds `budgetPlans`, `upcomingPayments` and `budgetPreferences`. Existing ledger records are unchanged.
- Main changes are in `frontend/js/pages/budgets.js`, `frontend/js/services/budgetEngine.js`, `budgetStore.js` and `db.js`. Navigation, translations and layout were updated.
- Added focused engine and screen tests under `frontend/tests/`. Updated npm development dependencies and the lockfile for the tests. Static output was regenerated and the preparation script now excludes tests.

### Verification and limits

- `npm run build` passed. No backend source changed, so unrelated regenerated backend output was left at the branch baseline.
- `node --test frontend/tests/transactionFilters.test.mjs frontend/tests/budgetEngine.test.mjs frontend/tests/budgetScreen.test.mjs` passed with 15 tests. The screen test uses jsdom and in-memory IndexedDB, including an additive upgrade and paid-link flow.
- Real-browser layout, device behavior and live integrations remain unverified. Reminders currently appear inside the budget page. Background notifications are not implemented.
- Budget calculations use recorded expenses in the selected currency. Refunds are not deducted from expense totals. Unlinked expenses count separately from schedules, so users should link matching records when available.

### Next

Review this phase with the owner before starting loans, as requested in the master brief. Remaining work includes loan calculations and prepayment simulation, shopping and bill review, dashboard and assistant improvements, and the outstanding integration checks described below. Multiple-account and SMS behavior and uncertain transaction matching still need verification.

---

## Previous handoff

Updated 2026-12-28 after a read-only continuation pass. No product code was changed in that pass. Owner asked to publish this handoff before the session limit so the next agent can continue without rediscovering the repo.

## Start here

- Repo: `kssajmal786-boop/kanakku` (spoken name "kannaku" / "kanakku"). Default branch `main` does **not** contain this file.
- Continue from branch `feature/transaction-filters-handoff` (tip was `1c9a414320ba2af722b54f38ad8dac40194157dc` before this doc update).
- Clone: `git clone --branch feature/transaction-filters-handoff https://github.com/kssajmal786-boop/kanakku.git`
- Do not assume a local Phase 1b snapshot or "184 passing backend tests" are on GitHub. They were not re-run here.

## What this branch already did

Transaction-view filters only. Stored records and the database schema were not changed.

- Inclusive From/To dates, Clear dates, and a Refund chip on the transactions page.
- Existing source chips kept, including Gmail + SMS.
- Refund = `type === 'refund'` OR `category === 'refund'` OR `metadata.smsTransactionKind` of `refund` or `reversal`.
- Helper: `frontend/js/services/transactionFilters.js`
- Tests: `frontend/tests/transactionFilters.test.mjs`

Verified this session: `node --test frontend/tests/transactionFilters.test.mjs` → **6 passed, 0 failed**. Node prints a typeless-package warning because `frontend/package.json` has no `"type": "module"`. That warning is not a failure.

Not verified this session: browser, mobile layout, `npm run build`, backend tests, Gmail, SMS, or Android.

## Code audit (read, not executed)

Architecture to keep. Do not rewrite into another framework unless the owner asks.

- Frontend: vanilla JS PWA in `frontend/`. Hash router (`frontend/js/router.js`). IndexedDB via Dexie (`frontend/js/services/db.js`). Amounts in the ledger are **paise integers**. UI rupees go through `transactionsAdapter.js` (`toRupees`, `* 100` on write).
- Static server: `frontend/server.js` (port 3000, proxies `/api`, `/auth`, `/gmail`, `/transactions`, `/ai`, `/health` to `BACKEND_URL` or `localhost:3001`).
- Backend: `backend/` Express + TypeScript. Google OAuth, Gmail parse, SMS parse, Gemini chat. Server is not the ledger.
- Android companion: `android-sms-companion/` (financial-alert extraction). Not run here.
- Pages that exist: dashboard, chat, transactions, reports, statements, gmail, settings. Bottom nav is those except statements.
- IndexedDB version **3** stores: `transactions`, `profile`, `syncMeta`, `statements`, `statementData`, `cashPools`, `chatConversations`, `chatMessages`. Per-user DB name `cashflow_db_user_<userId>`.
- Sign-in is required. Google and email both call the backend (`onboarding.js` → `apiClient.js`). Session restore needs `sessionStorage` tokens **and** `localStorage` user with a name (`app.js`). There is **no** on-device guest entry. Without the backend, the UI stops on onboarding.
- Tokens live in `sessionStorage` (`cf_access_token`, `cf_refresh_token`, `cf_token_expiry`), not localStorage.

Absent as product features (only incidental words in health score, AI copy, or Gmail/SMS promo filters):

- Configurable monthly income, fixed costs, planned savings, disposable income, category budgets, 75/100 warnings, pace warning.
- Upcoming payments (weekly / monthly / yearly / once) with due date, reminder, pause, mark paid.
- Loans / EMI / prepayment.
- Shopping list with quantity, unit price, and bill-session review.

Gmail, SMS, manual transactions, reports, PDF, receipt OCR, chat, English + Tamil strings: **code is present**. Treat them as unverified until exercised.

## Next build (owner said continue)

Implement **budgets and upcoming expenses** in the existing frontend. Do not start loans until this phase is in the handoff and pushed.

Rules:

- Preserve existing data and working screens. Reuse current CSS tokens and components (command-console theme, chips, forms, badges).
- Do not display example salaries, balances, or sample transactions as if they were the user's.
- Calculate in code. Disposable = monthly income − fixed costs − planned savings. Blank plan stays blank ("not set"), not a fake number.
- Category totals come from real expense transactions in the current month. Warn at 75% and 100% of a limit only when that limit was saved. Warn when month-to-date spending runs ahead of the disposable pace.
- Upcoming items: title, amount, category, due date, frequency (`weekly` | `monthly` | `yearly` | `once`), reminder days, paused, mark paid. Edit and soft-delete. Marking paid updates the schedule only. It must **not** insert a second expense. If a similar transaction already exists, say so.
- Suggest recurring merchants from history for confirmation. Dismissed or already-added merchants must not be suggested again.
- New IndexedDB version **4** only if needed (`budgetPlan`, `upcomingPayments`). Do not change transaction records or server SQL.
- Add `frontend/js/services/budgetEngine.js` as pure functions plus `frontend/tests/budgetEngine.test.mjs`. Cover disposable math, 75/100 thresholds, pace, next due after mark-paid, once-only completion, and suggestion deduping.
- Wire a Budgets page into `router.js`, `app.js` (`NAV_ITEMS`, `buildPages`, `renderPage`), and `i18n` `nav.budgets` in `frontend/i18n/en.js` and `frontend/i18n/ta.js`. Bottom nav already has 6 items at `min-width: 56px`; keep 390px from horizontal overflow.
- If the app must open with no backend, add an explicit "Continue on this device" path that calls `completeAuth` with a local user id, a non-empty name, and `workType` set so it lands in the main shell. Do not pretend Gmail is connected.

### Files the next agent should touch

- `frontend/js/services/db.js` (version 4 stores)
- `frontend/js/services/budgetEngine.js` (new, pure)
- `frontend/js/services/budgetStore.js` (new, Dexie; paise at rest)
- `frontend/js/pages/budgets.js` (new)
- `frontend/js/app.js`
- `frontend/js/router.js`
- `frontend/i18n/en.js`
- `frontend/i18n/ta.js`
- `frontend/tests/budgetEngine.test.mjs` (new)
- `frontend/js/pages/onboarding.js` only if adding device-local entry
- this `HANDOFF.md` when the phase is done

### Verify before pushing

1. `node --test frontend/tests/transactionFilters.test.mjs frontend/tests/budgetEngine.test.mjs`
2. Open the transactions page and the new budgets page. Check empty plan, saved plan math, category totals, overdue vs upcoming, pause, mark paid, and ~390px width.
3. Confirm existing transactions are unchanged after using budgets.

## Still later (do not start in the same phase)

1. Multiple Gmail accounts and SMS: verify connection and sync UI, Android companion settings, real-device sync.
2. Unified transactions: one payment seen from Gmail and SMS once; two equal payments stay two; uncertain-match review; manual edit vs the new filters.
3. Loans: lender, principal, rate, tenure, EMI, frequency, next payment, interest method, extra-repayment compare. State assumptions. Test zero interest and a payment that cannot cover interest.
4. Shopping and bills: list budget, qty × unit price, 75/90/100 warnings, OCR review before one expense, duplicate-bill check.
5. Dashboard and assistant: show the new plan, remaining budget, upcoming payments, loan status. Answers computed in code. Keep English, Tamil, and Tanglish. No invented figures.
6. Cross-feature tests and deploy checks (`DEPLOY_VERCEL.md`, `DEPLOY_FIREBASE.md`).

## Working agreement

Preserve existing data and working features. Reuse this architecture and UI. Never present sample financial values as real. After the budgets phase, update this file with changed files, IndexedDB version, tests run, and what is still open, push it, and stop for the owner before loans.

---

## Update 2026-12-31 — Gmail "no new data" fix

- Added `hdfcbank.net` and `.bank.in` sender domains.
- Gmail query exclusions now apply to the subject only, so OTP and promo footers no longer hide alerts.
- The server no longer skips emails from its own processed cache. The client sends the IDs it has saved (`knownMessageIds`).
- The sync cursor is held while emails are pending, and the first sync after this update re-reads the lookback window.
- Not tested against a live Gmail account.
