import { formatCurrency } from './currency.js';
import { parseAmount, localDay } from './budgetEngine.js';
import { safeToSpend, checkAffordability, reminderSchedule, balanceLedgerSnapshot } from './financialPlanning.js';
import { saveBudgetPlan, savePlanningSettings, saveGoal, recordGoalContribution, markRemindersDisplayed } from './planningStore.js';

export const escapeText = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const currencyText = value => value == null ? 'Not set' : formatCurrency(value / 100);
export const amountValue = value => Number.isSafeInteger(value) ? (value / 100).toFixed(2) : '';
export const field = (label, name, type, value = '', extra = '') => `<label class="form-group">
  <span class="form-label">${escapeText(label)}</span><input class="form-input" name="${name}" type="${type}"
  value="${escapeText(value)}" ${extra}></label>`;
export const moneyField = (label, name, value, required = false) =>
  field(label, name, 'number', amountValue(value), `min="0" step="0.01" ${required ? 'required' : ''}`);
export const readAmount = (form, name, optional = false) => {
  const value = String(form.get(name) ?? '').trim();
  if (!value && optional) return null;
  const amount = parseAmount(value);
  if (amount === null) throw new Error('Enter a valid amount.');
  return amount;
};
const row = (label, value) => `<div class="simple-money-row"><strong>${escapeText(label)}</strong>
  <strong>${escapeText(value)}</strong></div>`;

export function reminderBanner(data) {
  const due = reminderSchedule(data, data.today).filter(r => r.date === data.today && !r.delivered);
  return { due, html: due.length ? `<section class="console-panel planning-panel" id="planning-reminders">
    <h2>Today's reminders</h2>${due.map(r => row(r.event.title, r.event.date)).join('')}</section>` : '' };
}

export function recordReminderDisplay(root, data, due) {
  const page = root.closest('.page');
  if ((!page || page.classList.contains('active')) && root.isConnected && root.querySelector('#planning-reminders') && due.length)
    markRemindersDisplayed(data.currency, due.map(r => r.key), data.today).catch(() => {});
}

export function safePanel(data) {
  const guide = safeToSpend(data);
  const p = data.preferences || {};
  const alertText = alert => alert.kind === 'bills'
    ? `${alert.count} upcoming or overdue commitments total ${currencyText(alert.amount)}.`
    : alert.kind === 'pace' ? `Spending is ahead of plan. At this pace, this month could reach ${currencyText(alert.projected)}.`
    : alert.kind === 'exceeded' ? 'Recorded spending exceeds the planned spending envelope.'
    : `You have used ${alert.kind} of the planned spending envelope.`;
  const progress = guide.usage === null ? 0 : Math.min(100, guide.usage * 100);
  return `<section class="console-panel simple-money-panel planning-panel" id="safe-to-spend">
    <div class="console-panel-header"><h2 class="console-panel-title">Safe-to-Spend</h2>
      <span class="badge badge-neutral">${escapeText(guide.mode)}</span></div>
    <div class="daily-limit-amount">${escapeText(currencyText(guide.daily))}</div>
    <p class="text-sm text-muted">Daily spending limit · remaining today</p>
    <progress class="daily-limit-progress" max="100" value="${progress}" aria-label="Budget used"></progress>
    ${row('Next 7 days, within this month', currencyText(guide.weekly))}
    ${row('Remaining monthly spending budget', currencyText(guide.remaining))}
    ${row('Upcoming reserves', currencyText(guide.reserved))}
    ${guide.unrecordedPaid ? row('Paid schedules awaiting a linked expense', currencyText(guide.unrecordedPaid)) : ''}
    ${row('Planned savings', currencyText(guide.plannedSavings))}
    ${row('Days left in month', guide.daysLeft)}
    ${row('Daily average so far', currencyText(guide.dailyAverage))}
    ${row('Projected month at current pace', currencyText(guide.projectedSpending))}
    <p class="money-help">Estimates use recorded data. A budget estimate does not establish your bank balance.
      Unreceived income is never treated as cash available today.</p>
    ${guide.alerts.map(a => `<p class="badge badge-warning">${escapeText(alertText(a))}</p>`).join('')}
    <details><summary>Can I Afford This?</summary>
      <form data-safe-form="afford" class="budget-form">
        ${moneyField('Purchase amount', 'amount', null, true)}
        ${field('Description (optional)', 'description', 'text')}
        <button class="btn btn-primary" type="submit">Check affordability</button>
        <p role="status" data-result></p>
      </form></details>
    <details><summary>Planning settings and savings goals</summary>
      <form data-safe-form="settings" class="budget-form">
        ${moneyField('Expected monthly income', 'income', data.plan?.expectedIncome)}
        ${moneyField('Monthly savings target', 'savings', data.plan?.plannedSavings)}
        ${moneyField('Monthly spending limit (optional)', 'limit', data.plan?.monthlySpendingLimit)}
        ${moneyField('Other essential expenses still planned', 'essentials', p.essentialReserve || 0, true)}
        ${moneyField('Available balance confirmed by you today (optional)', 'balance', p.balanceDate === data.today ? p.confirmedBalance : null)}
        <p class="text-sm text-muted">Only enter a balance you have checked today. Exclude money outside this plan.
          Essential expenses must exclude bills already listed in the calendar.</p>
        <button class="btn btn-primary" type="submit">Save planning settings</button><p role="status" data-result></p>
      </form>
      <h3>Savings goals</h3>
      ${(p.goals || []).map(g => `<div class="simple-money-row"><div><strong>${escapeText(g.name)}</strong>
        <span>${escapeText(currencyText(g.saved))} of ${escapeText(currencyText(g.target))}</span></div></div>
        <details><summary>Edit goal</summary><form data-safe-form="edit-goal" data-id="${escapeText(g.id)}" class="budget-form">
          ${field('Goal name', 'name', 'text', g.name, 'required maxlength="120"')}
          ${moneyField('Target', 'target', g.target, true)}
          ${moneyField('Already saved', 'saved', g.saved, true)}
          ${moneyField('Monthly contribution', 'monthly', g.monthly, true)}
          <button class="btn btn-secondary" type="submit">Save goal</button><p role="status" data-result></p>
        </form></details>
        <form data-safe-form="contribution" data-id="${escapeText(g.id)}" class="budget-form">
        ${moneyField('Amount saved toward this goal', 'amount', null, true)}
        <button class="btn btn-secondary" type="submit">Record contribution</button><p role="status" data-result></p></form>`).join('')}
      <form data-safe-form="goal" class="budget-form">
        ${field('Goal name', 'name', 'text', '', 'required maxlength="120"')}
        ${moneyField('Target', 'target', null, true)}
        ${moneyField('Already saved', 'saved', 0, true)}
        ${moneyField('Monthly contribution', 'monthly', 0, true)}
        <button class="btn btn-secondary" type="submit">Add savings goal</button><p role="status" data-result></p>
      </form>
      <p class="text-sm text-muted">Goal contributions are included in the monthly savings target. The larger target is reserved.</p>
    </details>
  </section>`;
}

export function bindSafePanel(root, data, refresh) {
  const panel = root.querySelector('#safe-to-spend');
  if (!panel) return;
  panel.addEventListener('submit', async event => {
    const form = event.target.closest('[data-safe-form]');
    if (!form) return;
    event.preventDefault();
    const values = new FormData(form);
    const result = form.querySelector('[data-result]');
    try {
      if (form.dataset.safeForm === 'afford') {
        const outcome = checkAffordability(readAmount(values, 'amount'), safeToSpend(data));
        result.textContent = outcome.level + ' · ' + outcome.reason;
        return;
      }
      if (form.dataset.safeForm === 'settings') {
        await saveBudgetPlan({ ...data.plan, month: data.today.slice(0, 7), currency: data.currency,
          categoryLimits: data.plan?.categoryLimits || {}, expectedIncome: readAmount(values, 'income', true),
          plannedSavings: readAmount(values, 'savings', true), monthlySpendingLimit: readAmount(values, 'limit', true) });
        await savePlanningSettings(data.currency, { essentialReserve: readAmount(values, 'essentials'),
          confirmedBalance: readAmount(values, 'balance', true), balanceDate: data.today,
          balanceLedgerSnapshot: balanceLedgerSnapshot(data.transactions, data.currency, data.today),
          reminderDays: data.preferences.reminderDays || [7, 3, 1, 0] });
      } else if (['goal', 'edit-goal'].includes(form.dataset.safeForm)) {
        await saveGoal(data.currency, { id: form.dataset.id, name: String(values.get('name')).trim(), target: readAmount(values, 'target'),
          saved: readAmount(values, 'saved'), monthly: readAmount(values, 'monthly') });
      } else if (form.dataset.safeForm === 'contribution') {
        await recordGoalContribution(data.currency, form.dataset.id, readAmount(values, 'amount'), data.today);
      }
      await refresh();
    } catch (error) { result.textContent = error.message || 'Could not save.'; }
  });
}
