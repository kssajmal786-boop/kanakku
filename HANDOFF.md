# Smart Finance handoff

## Status

This branch adds transaction-view filters to the existing Kanakku frontend. It is an incremental change, and the full master brief remains open.

- Added an inclusive date range, a clear-dates button and a refund filter to the transaction page.
- Preserved the existing source chips, including the Gmail + SMS view.
- Refunds are recognized from the canonical refund category or SMS refund/reversal metadata, as well as a legacy refund type if present.
- Added a small filtering helper and six focused tests. All six passed locally. The adapted page passed a Node syntax check.
- No database schema or stored records were changed. Full browser, build and integration tests have not been run for this branch.

## Baseline and limitations

The GitHub main branch and the local Phase 1b snapshot differ. The page changes here were adapted to the GitHub version. The earlier local handoff reported Phase 1 audit and Phase 1b work, including 184 passing backend tests. Those historical results and the presence of the Phase 1b changes on GitHub main have not been verified for this branch. Do not assume they are deployed.

The repository already contains an Android companion directory and existing Gmail, SMS, transaction and reporting code. Verify actual behavior in the full checkout before deciding what to build. The local snapshot used for focused tests was incomplete.

## Files changed

- `frontend/js/pages/transactions.js`
- `frontend/js/services/transactionFilters.js`
- `frontend/tests/transactionFilters.test.mjs`
- `HANDOFF.md`

## Verification

Run `node --test frontend/tests/transactionFilters.test.mjs` for the focused tests. In a complete checkout, install dependencies, run the documented build and backend tests, then exercise the transaction page in a browser. Check combined source, type and date filters, empty results, refunds and mobile layout. The build script prepares static output from `frontend/`.

## Remaining work and phase plan

1. **Audit and plan.** Inventory the full checkout against the master brief. Record which features work, which are partial and which are absent. Reconcile the local Phase 1b history with the GitHub baseline and record actual test results.
2. **Multiple Gmail accounts and SMS.** Verify existing behavior and identify the remaining user-facing connection and sync flows. Check the Android companion's financial-alert extraction and settings display. Integration work and real-device verification remain open.
3. **Unified transactions.** Finish source preservation and uncertain-match review. Verify that one payment reported twice appears once and that separate equal-value payments remain separate. Check manual editing and the new filters against real canonical records.
4. **Budgets and upcoming expenses.** Add configurable monthly income, fixed costs and planned savings. Disposable income equals income minus fixed expenses minus planned savings. Show category totals, remaining budget and daily guidance from actual inputs. Warn at 75% and 100%, and when spending runs ahead of plan. Add weekly, monthly, yearly and one-time payments with due date, category, reminders and active status. Support edit, pause and mark paid. Suggest recurring items for confirmation and avoid double-counting.
5. **Loans.** Collect lender, original amount, outstanding principal, annual rate, start date, tenure, EMI, payment frequency, next payment and interest method. Show principal and interest components, remaining interest, total repayment and estimated completion. Compare extra repayments with the current schedule. State assumptions, validate inputs and explain EMI and prepayment. Test zero interest and payments that cannot cover interest.
6. **Shopping and bills.** Let users set a budget and add, edit or remove items with quantity and unit price. Show total, remaining balance and percentage used. Warn at 75%, 90% and 100%, and show any excess. Extend bill OCR for items, quantities, prices, subtotal, tax and discounts. Review before saving a session and one expense, retain a bill reference when supported and check for duplicate bills.
7. **Dashboard and assistant.** Show monthly income, expenses, savings, remaining budget, upcoming payments, recent transactions, category spending, trends and loan status. Extend the existing assistant with answers about spending, safe daily amounts, upcoming bills, affordability and loan interest. Calculate in code, distinguish estimates from actuals, and confirm changes. Preserve chat history and verify English, Tamil and Tanglish.
8. **Integration and validation.** Test the features together, including existing users, multiple sources, recurring dates, loan calculations and unclear bills. Verify deployment and device behavior in the appropriate environments.

## Working agreement

Preserve existing data and working features. Reuse the existing architecture and UI. Do not display example financial values as real. After each major phase, report changed files, database changes, tests and unfinished work, update this handoff and wait for owner approval before the next major phase.
