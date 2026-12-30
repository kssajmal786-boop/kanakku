import { getCurrentCurrency } from '../services/currency.js';
import { localDay, monthBounds, parseAmount, recurringSuggestions } from '../services/budgetEngine.js';
import { calendarEvents, dayOffset, reminderSchedule } from '../services/financialPlanning.js';
import { getPlanningData, saveCalendarItem, archiveCalendarItem, markCalendarItem, markLoanOccurrence,
  savePlanningSettings } from '../services/planningStore.js';
import { saveUpcomingPayment, archiveUpcomingPayment, setPaymentPaid, dismissSuggestion } from '../services/budgetStore.js';
import { escapeText as esc, currencyText as money, field, moneyField, readAmount,
  reminderBanner, recordReminderDisplay } from '../services/planningView.js';
import { knownParty } from '../services/transactionParty.js';

const categories = ['other', 'salary', 'income', 'loan', 'rent', 'subscription', 'mobile',
  'utilities', 'insurance', 'credit_card', 'reminder'];
const frequencies = ['once', 'weekly', 'monthly', 'yearly'];
const title = value => String(value).replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
const options = (values, selected) => values.map(v =>
  `<option value="${v}" ${v === selected ? 'selected' : ''}>${esc(title(v))}</option>`).join('');
const select = (label, name, values, selected) => `<label class="form-group"><span class="form-label">${esc(label)}</span>
  <select class="form-input" name="${name}">${options(values, selected)}</select></label>`;
const button = (action, text, key = '') => `<button type="button" class="btn btn-secondary"
  data-cal-action="${action}" data-key="${esc(key)}">${esc(text)}</button>`;
const weekday = day => (new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7;
const shiftMonth = (month, n) => {
  const date = new Date(month + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + n);
  return date.toISOString().slice(0, 7);
};

export async function renderCalendar(container) {
  const currency = getCurrentCurrency().code;
  const today = localDay();
  const state = { anchor: today, view: 'month', editing: null, paying: null, notice: '' };
  let data, visible = [];

  async function refresh() {
    try {
      data = await getPlanningData(currency, today);
      draw();
    } catch {
      container.innerHTML = '<section class="console-panel"><p>Calendar could not be loaded.</p><button class="btn btn-secondary" data-cal-action="retry">Retry</button></section>';
      container.onclick = event => { if (event.target.closest('[data-cal-action]')) refresh(); };
    }
  }
  function eventRow(e, controls = true) {
    const actions = !controls || e.kind === 'ledger' ? '' : `
      ${button(e.status === 'paid' ? 'undo' : 'paid', e.status === 'paid' ? 'Undo paid' :
        e.kind === 'reminder' ? 'Complete' : 'Mark paid', e.key)}
      ${['payment', 'income', 'reminder'].includes(e.kind) ? button('edit', 'Edit', e.key) : ''}`;
    return `<div class="simple-money-row"><div><strong>${esc(e.title)}</strong>
      <span>${esc(e.date)} · ${esc(title(e.category || e.kind))} · ${esc(title(e.status))}</span></div>
      <div><strong>${e.kind === 'reminder' ? '' : esc(money(e.amount))}</strong>
      <div class="budget-actions">${actions}</div></div></div>`;
  }
  function form(item = {}) {
    const kind = item.kind === 'payment' ? 'payment' : item.kind || 'payment';
    return `<form class="budget-form" data-calendar-form="event">
      <h3>${item.id ? 'Edit event' : 'Add event'}</h3>
      ${select('Event type', 'kind', item.id ? [kind] : ['payment', 'income', 'reminder'], kind)}
      ${field('Name', 'title', 'text', item.title || '', 'required maxlength="120"')}
      ${moneyField('Amount', 'amount', item.amount ?? 0, true)}
      ${select('Category', 'category', categories, item.category || 'other')}
      ${field('Due date', 'dueDate', 'date', item.dueDate || item.date || state.anchor, 'required')}
      ${select('Recurrence', 'frequency', frequencies, item.frequency || 'once')}
      ${field('Reminder date (optional)', 'reminderDate', 'date', item.reminderDate || '')}
      <label class="form-group"><span class="form-label">Notes</span><textarea class="form-input" name="notes">${esc(item.notes || '')}</textarea></label>
      <label><input type="checkbox" name="active" ${item.active !== false ? 'checked' : ''}> Active</label>
      ${kind === 'payment' && data.loans.length ? `<label class="form-group"><span class="form-label">Linked loan (optional)</span>
        <select class="form-input" name="loanId"><option value="">None</option>${data.loans.map(l =>
          `<option value="${esc(l.id)}" ${item.loanId === l.id ? 'selected' : ''}>${esc(l.lender)}</option>`).join('')}</select></label>` : ''}
      <div class="budget-actions"><button class="btn btn-primary" type="submit">Save event</button>
      ${button('cancel', 'Cancel')}${item.id ? button('archive', 'Delete event') : ''}</div>
      <p role="status" data-error></p></form>`;
  }
  function draw() {
    const month = state.anchor.slice(0, 7);
    const bounds = monthBounds(month);
    const start = state.view === 'month' ? dayOffset(bounds.start, -weekday(bounds.start))
      : dayOffset(state.anchor, -weekday(state.anchor));
    const end = state.view === 'month' ? dayOffset(bounds.end, 6 - weekday(bounds.end)) : dayOffset(start, 6);
    const events = calendarEvents({ ...data, from: start, to: end });
    const upcoming = calendarEvents({ ...data, from: today, to: dayOffset(today, 29) })
      .filter(e => e.status !== 'paid' && e.kind !== 'ledger');
    const history = calendarEvents({ ...data, from: dayOffset(today, -30), to: today })
      .filter(e => e.status === 'paid');
    const monthEvents = calendarEvents({ ...data, from: bounds.start, to: bounds.end });
    const unpaid = monthEvents.filter(e => ['payment', 'loan'].includes(e.kind) && e.status !== 'paid');
    const paid = monthEvents.filter(e => ['payment', 'loan'].includes(e.kind) && e.status === 'paid');
    const total = rows => rows.reduce((n, e) => n + e.amount, 0);
    const reminders = reminderBanner({ ...data, today });
    const scheduled = reminderSchedule(data, today, 30);
    const suggestions = recurringSuggestions(data.transactions.filter(t => knownParty(t)), data.payments, data.dismissed, currency);
    visible = [...events, ...upcoming, ...history];
    const cells = [];
    for (let date = start; date <= end; date = dayOffset(date, 1)) {
      cells.push(`<div class="calendar-cell ${date === today ? 'calendar-today' : ''} ${date.startsWith(month) ? '' : 'calendar-outside'}">
        <button type="button" data-cal-action="day" data-key="${date}">${Number(date.slice(8))}</button>
        ${events.filter(e => e.date === date).map(e => `<button type="button" class="calendar-event"
          data-category="${esc(e.category || e.kind)}" data-cal-action="select" data-key="${esc(e.key)}"
          title="${esc(e.title)} · ${esc(e.status)}">${esc(e.title)}</button>`).join('')}</div>`);
    }
    const selected = events.filter(e => e.date === state.anchor);
    container.innerHTML = `<div class="simple-dashboard planning-page">
      <header class="simple-dashboard-header"><div><h1 class="text-xl font-bold">Financial Calendar</h1>
      <p class="text-sm text-muted">Payments, income and reminders</p></div>${button('new', 'Add event')}</header>
      ${reminders.html}
      <section class="console-panel simple-money-panel">
        <div class="budget-cards">${[['Unpaid this month', money(total(unpaid))], ['Paid this month', money(total(paid))],
          ['Unpaid commitments', unpaid.length], ['Next payment', upcoming.find(e => ['payment', 'loan'].includes(e.kind))?.title || 'None']]
          .map(([a, b]) => `<div class="console-stat-card"><span>${esc(a)}</span><strong>${esc(b)}</strong></div>`).join('')}</div>
        <div class="budget-actions">${button('prev', 'Previous')}${button('next', 'Next')}${button('today', 'Today')}
        ${button('month', 'Month')}${button('week', 'Week')}</div>
        <h2>${esc(state.view === 'month' ? month : start + ' – ' + end)}</h2>
        <div class="calendar-grid">${['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(d => `<strong>${d}</strong>`).join('')}${cells.join('')}</div>
      </section>
      ${state.notice ? `<p role="status">${esc(state.notice)}</p>` : ''}
      ${state.editing ? `<section class="console-panel">${form(state.editing)}</section>` : ''}
      ${state.paying ? `<section class="console-panel"><form class="budget-form" data-calendar-form="payment-link">
        <h3>Mark paid · ${esc(state.paying.title)}</h3>
        <label class="form-group"><span class="form-label">Link a recorded expense</span><select name="transaction" class="form-input">
          <option value="">Mark paid without a linked expense</option>
          ${data.transactions.filter(t => t.type === 'expense' && t.amount === state.paying.amount &&
            (t.currency || 'INR') === currency && String(t.date).slice(0, 7) === state.paying.date.slice(0, 7) &&
            !data.payments.some(p => Object.values(p.paid || {}).some(v => v.transactionId === t.id)) &&
            !Object.values(data.loanPaid || {}).some(v => v.transactionId === t.id))
            .map(t => `<option value="${esc(t.id)}">${esc(String(t.date).slice(0,10))} · ${esc(money(t.amount))}</option>`).join('')}
        </select></label>
        <button class="btn btn-primary">Save paid status</button>${button('cancel-pay', 'Cancel')}
        <p role="status" data-error></p></form></section>` : ''}
      <section class="console-panel simple-money-panel"><h2>Selected day · ${esc(state.anchor)}</h2>
        ${selected.map(e => eventRow(e)).join('') || '<p>No events on this day.</p>'}</section>
      <section class="console-panel simple-money-panel"><h2>Next 30 days</h2>
        ${upcoming.map(e => eventRow(e)).join('') || '<p>No upcoming events.</p>'}</section>
      <section class="console-panel simple-money-panel"><h2>Payment history · last 30 days</h2>
        ${history.map(e => eventRow(e, false)).join('') || '<p>No recorded payments.</p>'}</section>
      <section class="console-panel simple-money-panel"><h2>Schedules</h2>
        ${[...data.payments.map(p => ({ ...p, kind: 'payment' })), ...data.items].filter(p => !p.archivedAt)
          .map(p => `<div class="simple-money-row"><div><strong>${esc(p.title)}</strong>
          <span>${esc(p.frequency)} · ${esc(p.active === false ? 'Paused' : 'Active')}</span></div>
          ${button('edit-schedule', 'Edit', p.kind + ':' + p.id)}
          ${button('toggle-schedule', p.active === false ? 'Resume' : 'Pause', p.kind + ':' + p.id)}</div>`).join('') || '<p>No schedules.</p>'}</section>
      <section class="console-panel simple-money-panel"><h2>Recurring payment suggestions</h2>
        <p>Review each suggestion before adding a schedule.</p>
        ${suggestions.map((s, i) => `<div class="simple-money-row"><strong>${esc(s.title)} · ${esc(money(s.amount))}</strong>
          ${button('suggest', 'Review', String(i))}${button('dismiss', 'Dismiss', String(i))}</div>`).join('') || '<p>No suggestions yet.</p>'}</section>
      <section class="console-panel simple-money-panel"><h2>Reminders</h2>
        <p>In-app reminders appear when you open the dashboard or calendar. They are not delivered while the app is closed.</p>
        <form class="budget-form" data-calendar-form="reminders">
          ${field('Days before due, separated by commas', 'days', 'text', (data.preferences.reminderDays || [7,3,1,0]).join(', '), 'required')}
          <button class="btn btn-secondary">Save preferences</button><p role="status" data-error></p></form>
        ${scheduled.map(r => `<div class="simple-money-row"><span>${esc(r.date)} · ${esc(r.event.title)}</span>
          <strong>${r.delivered ? 'Shown in app' : 'Scheduled'}</strong></div>`).join('')}</section>
    </div>`;
    recordReminderDisplay(container, { ...data, today }, reminders.due);
  }
  container.onclick = async event => {
    const b = event.target.closest('[data-cal-action]');
    if (!b) return;
    const action = b.dataset.calAction, key = b.dataset.key;
    const e = visible.find(v => v.key === key);
    try {
      if (action === 'prev' || action === 'next') {
        const n = action === 'prev' ? -1 : 1;
        state.anchor = state.view === 'week' ? dayOffset(state.anchor, n * 7) : shiftMonth(state.anchor.slice(0,7), n) + '-01';
      } else if (action === 'today') state.anchor = today;
      else if (action === 'month' || action === 'week') state.view = action;
      else if (action === 'day') state.anchor = key;
      else if (action === 'select' && e) { state.anchor = e.date; }
      else if (action === 'new') state.editing = {};
      else if (action === 'cancel') state.editing = null;
      else if (action === 'cancel-pay') state.paying = null;
      else if (action === 'edit-schedule' || action === 'toggle-schedule') {
        const [kind, ...parts] = key.split(':');
        const id = parts.join(':');
        const original = kind === 'payment' ? data.payments.find(p => p.id === id) : data.items.find(p => p.id === id);
        if (!original) throw new Error('Schedule not found.');
        if (action === 'edit-schedule') state.editing = { ...original, kind };
        else if (kind === 'payment') await saveUpcomingPayment({ ...original, active: original.active === false });
        else await saveCalendarItem({ ...original, active: original.active === false });
      }
      else if (action === 'edit' && e) {
        const original = e.kind === 'payment' ? data.payments.find(p => p.id === e.id) : data.items.find(p => p.id === e.id);
        if (original) state.editing = { ...original, kind: e.kind };
      } else if (action === 'archive' && state.editing?.id) {
        if (state.editing.kind === 'payment') await archiveUpcomingPayment(state.editing.id);
        else await archiveCalendarItem(state.editing.id);
        state.editing = null; state.notice = 'Event removed from future schedules.';
      } else if (['paid','undo'].includes(action) && e) {
        const undo = action === 'undo';
        if (['payment', 'loan'].includes(e.kind) && !undo) { state.paying = e; draw(); return; }
        if (e.kind === 'payment') await setPaymentPaid(e.id, e.date, null, undo);
        else if (e.kind === 'loan') await markLoanOccurrence(currency, e, undo);
        else await markCalendarItem(e.id, e.date, undo);
        state.notice = undo ? 'Status restored.' : 'Status recorded. No ledger transaction was created.';
      } else if (action === 'suggest') state.editing = { ...suggestions[Number(key)], kind: 'payment' };
      else if (action === 'dismiss') await dismissSuggestion(currency, suggestions[Number(key)].key);
      await refresh();
    } catch (error) { state.notice = error.message || 'Could not update event.'; draw(); }
  };
  container.onsubmit = async event => {
    const form = event.target.closest('[data-calendar-form]');
    if (!form) return;
    event.preventDefault();
    const f = new FormData(form);
    try {
      if (form.dataset.calendarForm === 'reminders') {
        const days = String(f.get('days')).split(',').map(s => s.trim());
        if (days.some(s => !/^\d+$/.test(s) || Number(s) > 365)) throw new Error('Enter whole days from 0 to 365.');
        await savePlanningSettings(currency, { essentialReserve: data.preferences.essentialReserve || 0,
          confirmedBalance: data.preferences.confirmedBalance ?? null, balanceDate: data.preferences.balanceDate || null,
          reminderDays: days.map(Number) });
      } else if (form.dataset.calendarForm === 'payment-link') {
        const transactionId = f.get('transaction') || null;
        if (state.paying.kind === 'loan') await markLoanOccurrence(currency, state.paying, false, transactionId);
        else await setPaymentPaid(state.paying.id, state.paying.date, transactionId);
        state.paying = null;
        state.notice = 'Paid status recorded.';
      } else {
        const item = { ...state.editing, title: String(f.get('title')).trim(), kind: f.get('kind'),
          amount: readAmount(f, 'amount'), category: f.get('category'), dueDate: f.get('dueDate'),
          frequency: f.get('frequency'), reminderDate: f.get('reminderDate') || null,
          notes: String(f.get('notes') || ''), active: f.has('active'), currency, loanId: f.get('loanId') || null };
        if (item.reminderDate && item.reminderDate > item.dueDate) throw new Error('Reminder must be on or before the due date.');
        if (item.kind === 'payment') await saveUpcomingPayment({ ...item, reminderDays: 3 });
        else await saveCalendarItem(item);
        state.editing = null; state.notice = 'Event saved.';
      }
      await refresh();
    } catch (error) { form.querySelector('[data-error]').textContent = error.message || 'Could not save.'; }
  };
  await refresh();
}
