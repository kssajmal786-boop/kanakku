import { t } from '../i18n.js';
import { formatCurrency, getCurrentCurrency } from '../services/currency.js';
import {
  calculateBudget, localDay, monthBounds, parseAmount, paymentOccurrences, recurringSuggestions
} from '../services/budgetEngine.js';
import {
  getBudgetData, saveBudgetPlan, saveUpcomingPayment, archiveUpcomingPayment, setPaymentPaid, dismissSuggestion
} from '../services/budgetStore.js';

const CATEGORIES = ['food', 'transport', 'shopping', 'health', 'education', 'entertainment',
  'utilities', 'bills', 'rent', 'subscription', 'insurance', 'tax', 'personal', 'grocery', 'other'];
const FREQUENCIES = ['once', 'weekly', 'monthly', 'yearly'];
const b = key => t('budget.' + key);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const amountInput = value => Number.isSafeInteger(value) ? (value / 100).toFixed(2) : '';
const money = value => value == null ? b('unset') : formatCurrency(value / 100);
const categoryName = category => t('transactions.categories')?.[category] || String(category || 'other').replace(/_/g, ' ');
const categoryOptions = selected => [...new Set([...CATEGORIES, selected])].map(c =>
  `<option value="${c}" ${c === selected ? 'selected' : ''}>${escape(categoryName(c))}</option>`).join('');
const action = (name, label, id = '', date = '') =>
  `<button type="button" class="btn btn-secondary" data-action="${name}" data-id="${escape(id)}" data-date="${escape(date)}">${escape(label)}</button>`;
const input = (label, name, type, value, extra = '') =>
  `<label class="form-group"><span class="form-label">${escape(label)}</span><input class="form-input" name="${escape(name)}" type="${type}" value="${escape(value)}" ${extra}></label>`;

export async function renderBudgets(container) {
  const [route, query] = (window.location.hash || '').split('?');
  const addingSubscription = route === '#/budgets' && new URLSearchParams(query || '').get('add') === 'subscription';
  if (addingSubscription) window.history.replaceState(null, '', '#/budgets');
  const state = { month: localDay().slice(0, 7), currency: getCurrentCurrency().code,
    editing: addingSubscription ? { category: 'subscription', frequency: 'monthly' } : null,
    paying: null, notice: '', suggestions: [], planDraft: null };
  let version = 0;
  let data;

  async function refresh() {
    const request = ++version;
    try {
      const result = await getBudgetData(state.month, state.currency);
      if (request !== version) return;
      data = result;
      state.suggestions = recurringSuggestions(data.transactions, data.payments, data.dismissed, state.currency);
      draw();
    } catch {
      if (request === version) container.innerHTML = `<div class="empty-state"><p>${escape(b('failed'))}</p>${action('retry', t('app.retry'))}</div>`;
    }
  }

  function draw() {
    const plan = data.plan || {};
    const today = localDay();
    const summary = calculateBudget({ month: state.month, currency: state.currency, plan,
      payments: data.payments, transactions: data.transactions, today });
    const { start, end } = monthBounds(state.month);
    const horizon = new Date(end + 'T00:00:00Z');
    horizon.setUTCDate(horizon.getUTCDate() + (state.month === today.slice(0, 7) ? 60 : 0));
    const until = horizon.toISOString().slice(0, 10);
    const occurrences = paymentOccurrences(data.payments, start, until);
    // Surface outstanding earlier occurrences when viewing the current month.
    if (state.month === today.slice(0, 7)) {
      const earliest = data.payments.map(p => p.dueDate).filter(d => d < start).sort()[0];
      if (earliest) {
        const previous = new Date(start + 'T00:00:00Z');
        previous.setUTCDate(previous.getUTCDate() - 1);
        occurrences.push(...paymentOccurrences(data.payments, earliest, previous.toISOString().slice(0, 10))
          .filter(p => !p.isPaid));
      }
    }
    occurrences.sort((a, c) => a.date.localeCompare(c.date));
    const cards = [
      [b('fixed'), summary.fixed], [b('disposable'), summary.disposable],
      [b('variable'), summary.variable], [b('remaining'), summary.remaining], [b('daily'), summary.daily]
    ];
    const categories = [...new Set([...CATEGORIES, ...Object.keys(plan.categoryLimits || {}),
      ...data.transactions.filter(t => t.type === 'expense' && t.category).map(t => t.category)])];
    const planValue = (name, saved) => state.planDraft ? (state.planDraft[name] || '') : amountInput(saved);
    const schedules = data.payments.filter(p => !p.archivedAt);
    container.innerHTML = `
      <div class="budget-page">
        <header class="section"><h1 class="text-xl font-bold">${escape(b('title'))}</h1>
          <p class="text-sm text-muted">${escape(b('subtitle'))}</p></header>
        ${state.notice ? `<p role="status" class="text-sm">${escape(state.notice)}</p>` : ''}
        <div class="console-panel">
          ${input(b('month'), 'month', 'month', state.month, 'id="budget-month" required')}
          <p class="text-xs text-muted">${escape(b('currencyNote'))} (${escape(state.currency)})</p>
          <form data-form="plan" class="budget-form">
            ${input(b('income'), 'income', 'number', planValue('income', plan.expectedIncome), 'min="0" step="0.01"')}
            ${input(b('savings'), 'savings', 'number', planValue('savings', plan.plannedSavings), 'min="0" step="0.01"')}
            <details><summary>${escape(b('categoryLimits'))}</summary>
              <p class="text-xs text-muted">${escape(b('optionalLimits'))}</p>
              <div class="budget-fields">${categories.map(c => input(categoryName(c), 'limit:' + c, 'number',
                planValue('limit:' + c, plan.categoryLimits?.[c]), 'min="0.01" step="0.01"')).join('')}</div>
            </details>
            <button class="btn btn-primary" type="submit">${escape(b('savePlan'))}</button>
          </form>
        </div>
        <section class="console-panel">
          <h2 class="console-panel-title">${escape(b('breakdown'))}</h2>
          <div class="budget-cards">${cards.map(([label, value]) => `<div class="console-stat-card">
            <span class="console-eyebrow">${escape(label)}</span><strong class="currency">${escape(money(value))}</strong>
          </div>`).join('')}</div>
          <p class="text-xs text-muted">${escape(b('explanation'))}</p>
          ${summary.paceAhead ? `<p class="badge badge-warning">${escape(b('pace'))}</p>` : ''}
          ${summary.remaining !== null && summary.remaining < 0 ? `<p class="badge badge-warning">${escape(b('shortfall'))}</p>` : ''}
          ${summary.limits.map(l => `<div class="budget-limit">
            <div class="flex flex-between"><span>${escape(categoryName(l.category))}</span>
              <span>${escape(money(l.spent))} / ${escape(money(l.limit))}</span></div>
            <progress max="1" value="${Math.min(1, l.ratio)}"></progress>
            ${l.warning ? `<span class="badge badge-warning">${escape(b(l.warning))}</span>` : ''}
          </div>`).join('')}
        </section>
        <section class="console-panel">
          <div class="flex flex-between items-center"><h2 class="console-panel-title">${escape(b('upcoming'))}</h2>
            ${action('new', b('addPayment'))}</div>
          ${state.editing ? paymentForm(state.editing) : ''}
          ${state.paying ? paymentLinkForm(state.paying) : ''}
          ${occurrences.length ? occurrences.map(p => {
            const days = Math.round((Date.parse(p.date + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
            const reminder = !p.isPaid && days < 0 ? b('overdue') :
              !p.isPaid && days <= p.reminderDays ? b('reminderDue') : '';
            return `<div class="budget-row"><div><strong>${escape(p.title)}</strong>
              <p class="text-xs text-muted">${escape(p.date)} · ${escape(categoryName(p.category))} · ${escape(money(p.amount))}</p>
              ${p.isPaid ? `<span class="badge badge-success">${escape(b('paid'))}</span>` :
                reminder ? `<span class="badge badge-warning">${escape(reminder)}</span>` : ''}</div>
              ${p.isPaid ? (p.archivedAt ? '' : action('undo', b('undoPaid'), p.id, p.date)) :
                action('pay', b('markPaid'), p.id, p.date)}</div>`;
          }).join('') : `<p class="text-muted">${escape(b('empty'))}</p>`}
        </section>
        <section class="console-panel">
          <h2 class="console-panel-title">${escape(b('schedules'))}</h2>
          ${schedules.length ? schedules.map(p => `<div class="budget-row"><div><strong>${escape(p.title)}</strong>
            <p class="text-xs text-muted">${escape(b(p.frequency))} · ${escape(p.dueDate)} · ${escape(b(p.active === false ? 'paused' : 'active'))}</p></div>
            <div class="budget-actions">${action('edit', b('edit'), p.id)}
              ${action('toggle', b(p.active === false ? 'resume' : 'pause'), p.id)}
              ${action('archive', b('archive'), p.id)}</div></div>`).join('') :
            `<p class="text-muted">${escape(b('noSchedules'))}</p>`}
        </section>
        ${state.suggestions.length ? `<section class="console-panel"><h2 class="console-panel-title">${escape(b('suggestions'))}</h2>
          <p class="text-xs text-muted">${escape(b('suggestionHelp'))}</p>
          ${state.suggestions.map((s, i) => `<div class="budget-row"><div>${escape(s.title)} · ${escape(money(s.amount))} · ${escape(b(s.frequency))}</div>
            <div class="budget-actions">${action('suggest', b('add'), String(i))}${action('dismiss', b('dismiss'), String(i))}</div></div>`).join('')}
        </section>` : ''}
      </div>`;
  }

  function paymentForm(p) {
    return `<form data-form="payment" class="budget-form">
      <h3>${escape(b(p.id ? 'editPayment' : 'addPayment'))}</h3>
      ${input(b('titleLabel'), 'title', 'text', p.title || '', 'required maxlength="120"')}
      ${input(b('amount'), 'amount', 'number', amountInput(p.amount), 'min="0.01" step="0.01" required')}
      <label class="form-group"><span class="form-label">${escape(b('category'))}</span>
        <select class="form-input" name="category">${categoryOptions(p.category || 'other')}</select></label>
      ${input(b('due'), 'dueDate', 'date', p.dueDate || localDay(), 'required')}
      <label class="form-group"><span class="form-label">${escape(b('frequency'))}</span>
        <select class="form-input" name="frequency">${FREQUENCIES.map(f =>
          `<option value="${f}" ${f === p.frequency ? 'selected' : ''}>${escape(b(f))}</option>`).join('')}</select></label>
      ${input(b('reminder'), 'reminderDays', 'number', p.reminderDays ?? 3, 'min="0" max="365" step="1" required')}
      <div class="budget-actions"><button type="submit" class="btn btn-primary">${escape(b('save'))}</button>
        ${action('cancel', b('cancel'))}</div></form>`;
  }

  function paymentLinkForm(p) {
    const linked = new Set(data.payments.flatMap(item => Object.values(item.paid || {}).map(entry => entry.transactionId)));
    const candidates = data.transactions.filter(t => t.type === 'expense' && t.amount === p.amount &&
      (t.currency || 'INR') === state.currency && String(t.date).slice(0, 7) === p.date.slice(0, 7) && !linked.has(t.id));
    return `<form data-form="paid" class="budget-form"><h3>${escape(b('markPaid'))} · ${escape(p.title)} · ${escape(p.date)}</h3>
      <label class="form-group"><span class="form-label">${escape(b('link'))}</span><select class="form-input" name="transaction" required>
        ${candidates.length ? `<option value="" selected disabled>${escape(b('chooseLink'))}</option>` : ''}
        <option value="none">${escape(b('noLink'))}</option>${candidates.map(t =>
          `<option value="${escape(t.id)}">${escape(String(t.date).slice(0, 10))} · ${escape(t.merchant || t.description || '')} · ${escape(money(t.amount))}</option>`).join('')}
      </select></label><p class="text-xs text-muted">${escape(b('linkHelp'))}</p>
      <div class="budget-actions"><button class="btn btn-primary" type="submit">${escape(b('markPaid'))}</button>
      ${action('cancel', b('cancel'))}</div></form>`;
  }

  async function perform(fn) {
    try {
      await fn();
      state.editing = null;
      state.paying = null;
      state.notice = b('saved');
      await refresh();
    } catch {
      state.notice = b('failed');
      if (data) draw();
    }
  }

  container.onchange = async event => {
    if (event.target.id === 'budget-month' && /^\d{4}-\d{2}$/.test(event.target.value)) {
      try { monthBounds(event.target.value); } catch { return; }
      state.month = event.target.value;
      state.planDraft = null;
      state.editing = state.paying = null;
      state.notice = '';
      await refresh();
    }
  };
  container.onclick = async event => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const planForm = container.querySelector('[data-form="plan"]');
    if (planForm) state.planDraft = Object.fromEntries(new FormData(planForm).entries());
    const { action: name, id, date } = button.dataset;
    const payment = data?.payments.find(p => p.id === id);
    state.notice = '';
    if (name === 'retry') return refresh();
    if (name === 'new') { state.editing = {}; state.paying = null; }
    if (name === 'edit' && payment) { state.editing = payment; state.paying = null; }
    if (name === 'cancel') { state.editing = state.paying = null; }
    if (name === 'pay' && payment) {
      const occurrence = paymentOccurrences([payment], date, date)[0];
      if (occurrence) { state.paying = occurrence; state.editing = null; }
    }
    if (name === 'suggest') { state.editing = { ...state.suggestions[Number(id)] }; state.paying = null; }
    if (name === 'toggle' && payment) return perform(() => saveUpcomingPayment({ ...payment, active: payment.active === false }));
    if (name === 'archive' && payment && window.confirm(b('archiveConfirm'))) return perform(() => archiveUpcomingPayment(id));
    if (name === 'undo' && payment) return perform(() => setPaymentPaid(id, date, null, true));
    if (name === 'dismiss') {
      const suggestion = state.suggestions[Number(id)];
      if (suggestion) return perform(() => dismissSuggestion(state.currency, suggestion.key));
    }
    if (data) draw();
  };
  container.onsubmit = async event => {
    event.preventDefault();
    const form = event.target;
    const fields = new FormData(form);
    if (form.dataset.form === 'plan') {
      state.planDraft = Object.fromEntries(fields.entries());
      const optional = name => fields.get(name) === '' ? null : parseAmount(fields.get(name));
      const expectedIncome = optional('income');
      const plannedSavings = optional('savings');
      const categoryLimits = {};
      let invalid = (fields.get('income') !== '' && expectedIncome === null) ||
        (fields.get('savings') !== '' && plannedSavings === null);
      for (const [key, value] of fields.entries()) {
        if (!key.startsWith('limit:') || value === '') continue;
        const amount = parseAmount(value);
        if (!amount) invalid = true;
        else categoryLimits[key.slice(6)] = amount;
      }
      if (invalid) { state.notice = b('failed'); draw(); return; }
      return perform(async () => {
        await saveBudgetPlan({ month: state.month, currency: state.currency, expectedIncome, plannedSavings, categoryLimits });
        state.planDraft = null;
      });
    }
    if (form.dataset.form === 'payment') {
      const payment = { ...(state.editing || {}), title: String(fields.get('title')).trim(),
        amount: parseAmount(fields.get('amount')), category: fields.get('category'),
        dueDate: fields.get('dueDate'), frequency: fields.get('frequency'),
        reminderDays: Number(fields.get('reminderDays')), currency: state.currency,
        active: state.editing?.active !== false };
      return perform(() => saveUpcomingPayment(payment));
    }
    if (form.dataset.form === 'paid' && state.paying) {
      const link = fields.get('transaction');
      return perform(() => setPaymentPaid(state.paying.id, state.paying.date, link && link !== 'none' ? link : null));
    }
  };
  container.innerHTML = `<div class="spinner" aria-label="${escape(t('app.loading'))}"></div>`;
  await refresh();
  if (addingSubscription) {
    container.querySelector('[data-form="payment"]')?.scrollIntoView?.({ block: 'start' });
    container.querySelector('[data-form="payment"] [name="title"]')?.focus();
  }
}
