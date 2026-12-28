import { t } from '../i18n.js';
import { formatCurrency, getCurrentCurrency } from '../services/currency.js';
import { localDay, parseAmount } from '../services/budgetEngine.js';
import { validateLoan, compareLoan, estimateInstallment } from '../services/loanEngine.js';
import { getLoans, saveLoan, archiveLoan } from '../services/loanStore.js';

const l = key => t('loan.' + key);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const money = value => value == null ? '—' : formatCurrency(value / 100);
const amountInput = value => Number.isSafeInteger(value) ? (value / 100).toFixed(2) : '';
const button = (action, label, id = '') =>
  `<button type="button" class="btn btn-secondary" data-loan-action="${action}" data-id="${escape(id)}">${escape(label)}</button>`;
const field = (label, name, type, value = '', extra = '') =>
  `<label class="form-group"><span class="form-label">${escape(l(label))}</span>
    <input class="form-input" name="${name}" type="${type}" value="${escape(value)}" ${extra}></label>`;
const select = (label, name, options, value) =>
  `<label class="form-group"><span class="form-label">${escape(l(label))}</span>
    <select class="form-input" name="${name}">${options.map(option =>
      `<option value="${option}" ${option === value ? 'selected' : ''}>${escape(l(option))}</option>`).join('')}</select></label>`;

export async function renderLoans(container) {
  const currency = getCurrentCurrency().code;
  let loans = [];
  let selected = null;
  let editing = null;
  let extra = '';
  let page = 0;
  let notice = '';
  const pageSize = 12;

  async function refresh() {
    try {
      loans = await getLoans(currency);
      draw();
    } catch {
      container.innerHTML = `<div class="empty-state"><p>${escape(l('failed'))}</p>${button('retry', t('app.retry'))}</div>`;
    }
  }

  function loanForm(loan) {
    const value = loan || {};
    return `<form data-loan-form class="budget-form">
      <h2>${escape(l(value.id ? 'edit' : 'add'))}</h2>
      <div class="budget-fields">
        ${field('name', 'lender', 'text', value.lender, 'required maxlength="120"')}
        ${field('original', 'original', 'number', amountInput(value.original), 'required min="0.01" step="0.01"')}
        ${field('outstanding', 'outstanding', 'number', amountInput(value.outstanding), 'required min="0" step="0.01"')}
        ${field('rate', 'annualRate', 'number', value.annualRate ?? '', 'required min="0" max="1000" step="0.0001"')}
        ${field('start', 'startDate', 'date', value.startDate || localDay(), 'required')}
        ${field('tenure', 'tenureMonths', 'number', value.tenureMonths ?? '', 'required min="1" max="1200" step="1"')}
        ${field('next', 'nextDate', 'date', value.nextDate || localDay(), 'required')}
        ${select('frequency', 'frequency', ['weekly', 'monthly', 'yearly'], value.frequency || 'monthly')}
        ${select('method', 'method', ['reducing', 'interestOnly'], value.method || 'reducing')}
        <div id="installment-field" ${value.method === 'interestOnly' ? 'hidden' : ''}>
          ${field('installment', 'installment', 'number', amountInput(value.installment), 'min="0" step="0.01"')}
          ${button('estimate', l('estimateInstallment'))}
        </div>
      </div>
      <div class="budget-actions"><button class="btn btn-primary" type="submit">${escape(l('save'))}</button>
        ${button('cancel', l('cancel'))}</div></form>`;
  }

  function resultHTML(loan) {
    const extraAmount = extra === '' ? 0 : parseAmount(extra);
    if (extraAmount === null) return `<p>${escape(l('invalid'))}</p>`;
    try {
      const { baseline, accelerated, interestSaved, paymentsSaved, daysSaved } = compareLoan(loan, extraAmount);
      const first = baseline.schedule[0];
      const cards = [
        ['outstanding', loan.outstanding], ['totalInterest', baseline.totalInterest],
        ['totalPaid', baseline.totalPaid]
      ];
      const status = baseline.status === 'insufficient' ? l('insufficient') : baseline.status === 'limit' ? l('limit') : '';
      const rows = baseline.schedule.slice(page * pageSize, (page + 1) * pageSize);
      return `<div class="budget-cards">${cards.map(([label, amount]) => `<div class="console-stat-card">
          <span class="console-eyebrow">${escape(l(label))}</span><strong>${escape(money(amount))}</strong></div>`).join('')}</div>
        ${status ? `<p class="badge badge-warning">${escape(status)}</p>` : ''}
        <p>${escape(l('completion'))} · ${escape(baseline.completionDate || '—')}</p>
        <p>${escape(l('periods'))} · ${baseline.status === 'paid' ? baseline.schedule.length : '—'}</p>
        ${loan.method === 'reducing' ? `<p>${escape(l('estimatedInstallment'))} · ${escape(money(estimateInstallment(loan)))}</p>` : ''}
        ${first ? `<p>${escape(l('first'))} · ${escape(l('principal'))} ${escape(money(first.principal))}
          · ${escape(l('interest'))} ${escape(money(first.interest))}
          · ${escape(l('payment'))} ${escape(money(first.payment))}</p>` : ''}
        <h3>${escape(l('compare'))}</h3>
        <div class="budget-cards">
          <div class="console-stat-card"><span>${escape(l('savedInterest'))}</span><strong>${escape(money(interestSaved))}</strong></div>
          <div class="console-stat-card"><span>${escape(l('savedPayments'))}</span><strong>${paymentsSaved ?? '—'}</strong></div>
          <div class="console-stat-card"><span>${escape(l('savedDays'))}</span><strong>${daysSaved ?? '—'}</strong></div>
          <div class="console-stat-card"><span>${escape(l('accelerated'))}</span><strong>${escape(accelerated.completionDate || '—')}</strong></div>
        </div>
        ${rows.length ? `<details><summary>${escape(l('schedule'))}</summary>
          <div class="loan-table-wrap"><table class="loan-table"><thead><tr><th>${escape(l('next'))}</th>
            <th>${escape(l('payment'))}</th><th>${escape(l('principal'))}</th><th>${escape(l('interest'))}</th><th>${escape(l('balance'))}</th>
          </tr></thead><tbody>${rows.map(r => `<tr><td>${escape(r.date)}</td><td>${escape(money(r.payment))}</td>
            <td>${escape(money(r.principal))}</td><td>${escape(money(r.interest))}</td><td>${escape(money(r.balance))}</td></tr>`).join('')}
          </tbody></table></div><div class="budget-actions">
            ${page > 0 ? button('previous', l('previous')) : ''}
            ${(page + 1) * pageSize < baseline.schedule.length ? button('nextPage', l('nextPage')) : ''}
          </div></details>` : ''}`;
    } catch {
      return `<p>${escape(l('failed'))}</p>`;
    }
  }

  function draw() {
    const current = loans.find(loan => loan.id === selected);
    container.innerHTML = `<div class="budget-page">
      <header><h1 class="text-xl font-bold">${escape(l('title'))}</h1><p class="text-muted">${escape(l('subtitle'))} · ${escape(currency)}</p></header>
      ${notice ? `<p role="status">${escape(notice)}</p>` : ''}
      <section class="console-panel">
        ${button('new', l('add'))}
        ${editing ? loanForm(editing) : ''}
        ${loans.length ? loans.map(loan => `<div class="budget-row"><div><strong>${escape(loan.lender)}</strong>
          <p class="text-xs text-muted">${escape(money(loan.outstanding))} · ${escape(l(loan.frequency))}</p></div>
          <div class="budget-actions">${button('view', l('select'), loan.id)}${button('edit', l('edit'), loan.id)}
            ${button('archive', l('archive'), loan.id)}</div></div>`).join('') : `<p>${escape(l('empty'))}</p>`}
      </section>
      ${current ? `<section class="console-panel"><h2 class="console-panel-title">${escape(l('estimate'))} · ${escape(current.lender)}</h2>
        <label class="form-group"><span class="form-label">${escape(l('extra'))}</span>
          <input class="form-input" id="loan-extra" type="number" min="0" step="0.01" value="${escape(extra)}"></label>
        <div id="loan-results">${resultHTML(current)}</div></section>` : ''}
      <section class="console-panel"><p class="text-sm text-muted">${escape(l('assumptions'))}</p>
        <p class="text-sm text-muted">${escape(l('budgetNote'))}</p>
        <h2 class="console-panel-title">${escape(l('education'))}</h2>
        <p>${escape(l('emiHelp'))}</p><p>${escape(l('principalHelp'))}</p><p>${escape(l('prepayHelp'))}</p>
      </section></div>`;
    updateMethod();
  }

  function updateMethod() {
    const form = container.querySelector('[data-loan-form]');
    if (!form) return;
    const field = form.querySelector('#installment-field');
    const input = field.querySelector('input');
    const interestOnly = form.elements.method.value === 'interestOnly';
    field.hidden = interestOnly;
    input.disabled = interestOnly;
    input.required = !interestOnly;
  }

  container.onclick = async event => {
    const target = event.target.closest('[data-loan-action]');
    if (!target) return;
    const { loanAction: action, id } = target.dataset;
    notice = '';
    if (action === 'retry') return refresh();
    if (action === 'estimate') {
      const form = container.querySelector('[data-loan-form]');
      try {
        const amount = estimateInstallment(readLoan(form));
        form.elements.installment.value = amountInput(amount);
      } catch { notice = l('invalid'); showNotice(); }
      return;
    }
    if (action === 'new') editing = {};
    if (action === 'cancel') editing = null;
    if (action === 'edit') editing = loans.find(loan => loan.id === id);
    if (action === 'view') { selected = id; editing = null; extra = ''; page = 0; }
    if (action === 'archive' && window.confirm(l('confirm'))) {
      try {
        await archiveLoan(id);
        if (selected === id) selected = null;
        if (editing?.id === id) editing = null;
        return refresh();
      } catch { notice = l('failed'); }
    }
    if (action === 'previous' || action === 'nextPage') {
      page = Math.max(0, page + (action === 'previous' ? -1 : 1));
      const current = loans.find(loan => loan.id === selected);
      const results = container.querySelector('#loan-results');
      if (current && results) {
        results.innerHTML = resultHTML(current);
        const details = results.querySelector('details');
        if (details) details.open = true;
      }
      return;
    }
    draw();
  };
  container.onchange = event => {
    if (event.target.name === 'method') updateMethod();
  };
  container.oninput = event => {
    if (event.target.id !== 'loan-extra') return;
    extra = event.target.value;
    page = 0;
    const current = loans.find(loan => loan.id === selected);
    if (current) container.querySelector('#loan-results').innerHTML = resultHTML(current);
  };
  container.onsubmit = async event => {
    if (!event.target.matches('[data-loan-form]')) return;
    event.preventDefault();
    const loan = readLoan(event.target);
    if (!validateLoan(loan)) { notice = l('invalid'); showNotice(); return; }
    try {
      selected = await saveLoan(loan);
      editing = null;
      extra = '';
      page = 0;
      notice = l('saved');
      await refresh();
    } catch { notice = l('failed'); showNotice(); }
  };
  function readLoan(element) {
    const form = new FormData(element);
    return { ...(editing?.id ? { id: editing.id } : {}), currency,
      lender: String(form.get('lender') || '').trim(), original: parseAmount(form.get('original')),
      outstanding: parseAmount(form.get('outstanding')), annualRate: form.get('annualRate') === '' ? NaN : Number(form.get('annualRate')),
      tenureMonths: Number(form.get('tenureMonths')), startDate: form.get('startDate'), nextDate: form.get('nextDate'),
      frequency: form.get('frequency'), method: form.get('method'), installment: parseAmount(form.get('installment')) };
  }
  function showNotice() {
    let status = container.querySelector('[role="status"]');
    if (!status) {
      status = document.createElement('p');
      status.setAttribute('role', 'status');
      container.querySelector('[data-loan-form]')?.prepend(status);
    }
    if (status) status.textContent = notice;
  }
  container.innerHTML = `<div class="spinner" aria-label="${escape(t('app.loading'))}"></div>`;
  await refresh();
}
