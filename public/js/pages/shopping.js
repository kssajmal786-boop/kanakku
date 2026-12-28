import { t } from '../i18n.js';
import { formatCurrency, getCurrentCurrency } from '../services/currency.js';
import { localDay, parseAmount, validDay } from '../services/budgetEngine.js';
import { shoppingTotals, shoppingWarning, parseBillDetails } from '../services/shoppingEngine.js';
import { getShoppingData, saveShoppingDraft, completeShopping, previewBillMatches } from '../services/shoppingStore.js';
import { extractReceiptData } from '../services/receiptOcr.js';

const s = key => t('shopping.' + key);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const money = value => formatCurrency(value / 100);
const amountInput = value => Number.isSafeInteger(value) ? (value / 100).toFixed(2) : '';
const button = (action, label) => `<button type="button" class="btn btn-secondary" data-shop-action="${action}">${escape(label)}</button>`;
const field = (label, name, type, value, extra = '') =>
  `<label class="form-group"><span class="form-label">${escape(s(label))}</span>
    <input class="form-input" name="${name}" type="${type}" value="${escape(value)}" ${extra}></label>`;
const options = (label, name, values, selected) =>
  `<label class="form-group"><span class="form-label">${escape(s(label))}</span><select class="form-input" name="${name}">
    ${values.map(v => `<option value="${v}" ${v === selected ? 'selected' : ''}>${escape(s(v))}</option>`).join('')}
  </select></label>`;

function itemRow(item = {}) {
  return `<div class="shopping-item budget-fields" data-item>
    <label class="form-group"><span class="form-label">${escape(s('item'))}</span>
      <input class="form-input" data-field="name" value="${escape(item.name || '')}" required maxlength="120"></label>
    <label class="form-group"><span class="form-label">${escape(s('quantity'))}</span>
      <input class="form-input" data-field="quantity" type="number" min="0.001" max="100000" step="0.001" value="${escape(item.quantity ?? 1)}" required></label>
    <label class="form-group"><span class="form-label">${escape(s('unit'))}</span>
      <input class="form-input" data-field="unitPrice" type="number" min="0" step="0.01" value="${amountInput(item.unitPrice)}" required></label>
    <label class="form-group"><span class="form-label">${escape(s('category'))}</span>
      <input class="form-input" data-field="category" value="${escape(item.category || '')}" maxlength="60"></label>
    <div class="budget-actions"><strong data-line-total></strong>${button('remove', s('remove'))}</div>
  </div>`;
}

function readItems(form) {
  return [...form.querySelectorAll('[data-item]')].map(row => ({
    name: row.querySelector('[data-field="name"]').value.trim(),
    quantity: Number(row.querySelector('[data-field="quantity"]').value),
    unitPrice: parseAmount(row.querySelector('[data-field="unitPrice"]').value),
    category: row.querySelector('[data-field="category"]').value.trim()
  }));
}

export async function renderShopping(container) {
  const currency = getCurrentCurrency().code;
  let data = { draft: null, history: [] };
  let review = null;
  let matches = null;
  let notice = '';
  let busy = false;

  async function refresh() {
    try { data = await getShoppingData(currency); draw(); }
    catch { container.innerHTML = `<p>${escape(s('failed'))}</p>${button('retry', t('app.retry'))}`; }
  }

  function reviewForm(bill) {
    const items = bill.items || [];
    const itemSubtotal = (() => { try { return shoppingTotals(items).subtotal; } catch { return 0; } })();
    const subtotalAuto = bill.subtotal === itemSubtotal;
    const totalAuto = bill.total === bill.subtotal - bill.discount + bill.tax;
    return `<section class="console-panel"><h2 class="console-panel-title">${escape(s('review'))}</h2>
      <form data-shop-form="review" class="budget-form" data-subtotal-auto="${subtotalAuto}" data-total-auto="${totalAuto}">
        <div class="budget-fields">
          ${field('merchant', 'merchant', 'text', bill.merchant, 'required maxlength="120"')}
          ${field('date', 'date', 'date', bill.date, 'required')}
          ${field('billNumber', 'billNumber', 'text', bill.billNumber || '', 'maxlength="80"')}
          ${options('method', 'paymentMethod', ['unknown','cash','upi','card','bank'], bill.paymentMethod || 'unknown')}
          ${options('category', 'category', ['shopping','grocery','food','other'], bill.category || 'shopping')}
        </div>
        <h3>${escape(s('lines'))}</h3>
        <div data-lines>${items.map(itemRow).join('')}</div>${button('add-line', s('addItem'))}
        <div class="budget-fields">
          ${field('subtotal', 'subtotal', 'number', amountInput(bill.subtotal), 'required min="0" step="0.01"')}
          ${field('discount', 'discount', 'number', amountInput(bill.discount), 'required min="0" step="0.01"')}
          ${field('tax', 'tax', 'number', amountInput(bill.tax), 'required min="0" step="0.01"')}
          ${field('total', 'total', 'number', amountInput(bill.total), 'required min="0.01" step="0.01"')}
        </div>
        <p data-difference class="badge badge-warning" hidden>${escape(s('difference'))}</p>
        ${matches?.candidates.length ? `<div class="form-group"><p class="badge badge-warning">${escape(s('match'))}</p>
          <label><span class="form-label">${escape(s('choose'))}</span>
            <select class="form-input" name="choice" required><option value="">${escape(s('choose'))}</option>
              ${matches.candidates.filter(c => c.amount === bill.total && c.date === bill.date).map(c =>
                `<option value="${escape(c.id)}">${escape(s('linked'))} · ${escape(c.merchant)} · ${escape(money(c.amount))}</option>`).join('')}
              ${matches.candidates.some(c => c.exact) ? '' : `<option value="separate">${escape(s('separate'))}</option>`}
            </select></label></div>` : ''}
        <div class="budget-actions"><button class="btn btn-primary" type="submit">${escape(s('confirm'))}</button>
          ${button('cancel-review', s('cancel'))}</div>
      </form></section>`;
  }

  function draw() {
    const draft = data.draft;
    container.innerHTML = `<div class="budget-page">
      <header><h1 class="text-xl font-bold">${escape(s('title'))}</h1><p class="text-muted">${escape(s('subtitle'))} · ${escape(currency)}</p></header>
      ${notice ? `<p role="status">${escape(notice)}</p>` : ''}
      ${review ? reviewForm(review) : `<section class="console-panel">
        <form data-shop-form="draft" class="budget-form">
          ${field('budget', 'budget', 'number', amountInput(draft?.budget), 'required min="0.01" step="0.01"')}
          <div class="budget-cards" data-summary></div><p data-warning class="badge badge-warning" hidden></p>
          <div data-lines>${(draft?.items || []).map(itemRow).join('')}</div>
          ${button('add-line', s('addItem'))}
          <div class="budget-actions"><button class="btn btn-primary" type="submit">${escape(s('setBudget'))}</button>
            ${button('checkout', s('checkout'))}</div>
        </form>
        <label class="form-group"><span class="form-label">${escape(s('scan'))}</span>
          <input type="file" class="form-input" id="shopping-scan" accept="image/*"></label>
        <p class="text-xs text-muted">${escape(s('scanHelp'))}</p>
        <p role="status" id="shopping-progress"></p>
      </section>`}
      <section class="console-panel"><h2 class="console-panel-title">${escape(s('history'))}</h2>
        ${data.history.length ? data.history.map(session => `<div class="budget-row">
          <strong>${escape(session.bill.merchant)}</strong><span>${escape(session.bill.date)} · ${escape(money(session.bill.total))}</span>
        </div>`).join('') : `<p>${escape(s('empty'))}</p>`}</section>
    </div>`;
    updateTotals();
  }

  function updateTotals() {
    const form = container.querySelector('[data-shop-form]');
    if (!form) return;
    const rows = [...form.querySelectorAll('[data-item]')];
    const items = readItems(form);
    let totals;
    try { totals = shoppingTotals(items); } catch { totals = null; }
    rows.forEach((row, i) => {
      const line = items[i];
      const value = line.unitPrice !== null && Number.isFinite(line.quantity) && line.quantity > 0
        ? Math.round(line.quantity * line.unitPrice) : null;
      row.querySelector('[data-line-total]').textContent = value === null ? '—' : money(value);
    });
    if (form.dataset.shopForm === 'draft') {
      const budget = parseAmount(form.elements.budget.value);
      const summary = form.querySelector('[data-summary]');
      const values = [['spent', totals?.subtotal ?? null], ['remaining', totals && budget ? budget - totals.subtotal : null],
        ['used', totals && budget ? (totals.subtotal / budget * 100).toFixed(1) + '%' : null]];
      summary.innerHTML = values.map(([label, value]) => `<div class="console-stat-card">
        <span>${escape(s(label))}</span><strong>${escape(value === null ? '—' : label === 'used' ? value : money(value))}</strong>
      </div>`).join('');
      const warning = totals && shoppingWarning(totals.subtotal, budget);
      const el = form.querySelector('[data-warning]');
      el.hidden = !warning;
      el.textContent = warning ? s(warning) + (warning === 'exceeded' ? ' · ' + s('excess') + ' ' + money(totals.subtotal - budget) : '') : '';
    } else {
      if (form.dataset.subtotalAuto === 'true' && totals) form.elements.subtotal.value = amountInput(totals.subtotal);
      const subtotal = parseAmount(form.elements.subtotal.value);
      const discount = parseAmount(form.elements.discount.value);
      const tax = parseAmount(form.elements.tax.value);
      const calculated = subtotal !== null && discount !== null && tax !== null ? subtotal - discount + tax : null;
      if (form.dataset.totalAuto === 'true' && calculated !== null && calculated >= 0) {
        form.elements.total.value = amountInput(calculated);
      }
      const total = parseAmount(form.elements.total.value);
      const differs = (items.length && totals && subtotal !== totals.subtotal) ||
        (calculated !== null && total !== null && total !== calculated);
      form.querySelector('[data-difference]').hidden = !differs;
    }
  }

  function readDraft() {
    const form = container.querySelector('[data-shop-form="draft"]');
    const budget = parseAmount(form.elements.budget.value);
    const items = readItems(form);
    if (!budget) throw new Error('invalid');
    shoppingTotals(items);
    return { ...(data.draft || {}), currency, budget, items };
  }

  function readBill(form) {
    const items = readItems(form);
    shoppingTotals(items);
    const bill = { ...review, currency, items, merchant: form.elements.merchant.value.trim(),
      date: form.elements.date.value, billNumber: form.elements.billNumber.value.trim(),
      paymentMethod: form.elements.paymentMethod.value, category: form.elements.category.value,
      subtotal: parseAmount(form.elements.subtotal.value), discount: parseAmount(form.elements.discount.value),
      tax: parseAmount(form.elements.tax.value), total: parseAmount(form.elements.total.value) };
    if (!bill.merchant || !validDay(bill.date) || bill.subtotal === null || bill.discount === null ||
        bill.tax === null || !bill.total || bill.discount > bill.subtotal) throw new Error('invalid');
    return bill;
  }

  function startReview(parsed = null) {
    const draft = data.draft;
    const items = parsed?.items?.length ? parsed.items : draft.items;
    const subtotal = parsed?.subtotal ?? shoppingTotals(items).subtotal;
    const discount = parsed?.discount ?? 0;
    const tax = parsed?.tax ?? 0;
    review = { currency, items, merchant: parsed?.merchant || '', date: parsed?.date || localDay(),
      paymentMethod: parsed?.paymentMethod || 'unknown', category: 'shopping', billNumber: parsed?.billNumber || '',
      fingerprint: parsed?.fingerprint || null, source: parsed ? 'receipt' : 'manual',
      subtotal, discount, tax, total: parsed ? (parsed.total ?? null) : Math.max(0, subtotal - discount + tax) };
    matches = null;
    notice = '';
    draw();
  }

  container.onclick = async event => {
    const target = event.target.closest('[data-shop-action]');
    if (!target || busy) return;
    const action = target.dataset.shopAction;
    if (action === 'retry') return refresh();
    if (action === 'add-line') {
      container.querySelector('[data-lines]').insertAdjacentHTML('beforeend', itemRow());
      updateTotals();
    }
    if (action === 'remove') { target.closest('[data-item]').remove(); updateTotals(); }
    if (action === 'cancel-review') { review = matches = null; notice = ''; draw(); }
    if (action === 'checkout') {
      busy = true;
      try { data.draft = await saveShoppingDraft(readDraft()); startReview(); }
      catch { notice = s('invalid'); const status = container.querySelector('#shopping-progress'); if (status) status.textContent = notice; }
      finally { busy = false; }
    }
  };
  container.oninput = event => {
    const form = event.target.closest('[data-shop-form]');
    if (!form) return;
    if (form.dataset.shopForm === 'review') {
      if (event.target.name === 'subtotal') form.dataset.subtotalAuto = 'false';
      if (event.target.name === 'total') form.dataset.totalAuto = 'false';
      if (matches && event.target.name !== 'choice') {
        matches = null;
        form.elements.choice?.closest('.form-group')?.remove();
      }
    }
    updateTotals();
  };
  container.onchange = async event => {
    if (event.target.id !== 'shopping-scan' || !event.target.files?.[0] || busy) return;
    const file = event.target.files[0];
    busy = true;
    const status = container.querySelector('#shopping-progress');
    if (status) status.textContent = s('processing');
    try {
      data.draft = await saveShoppingDraft(readDraft());
      const result = await extractReceiptData(file, ({ progress }) => {
        if (status) status.textContent = s('processing') + ' ' + progress + '%';
      });
      const details = parseBillDetails(result.rawText);
      startReview({ ...details, merchant: result.merchant === 'Retail Merchant' ? '' : result.merchant,
        date: result.date, paymentMethod: result.paymentMethod });
    } catch {
      if (status) status.textContent = s('ocrFailed');
      event.target.value = '';
    } finally { busy = false; }
  };
  container.onsubmit = async event => {
    const form = event.target;
    if (!form.matches('[data-shop-form]')) return;
    event.preventDefault();
    if (busy) return;
    busy = true;
    try {
      if (form.dataset.shopForm === 'draft') {
        data.draft = await saveShoppingDraft(readDraft());
        notice = s('draftSaved');
        draw();
      } else {
        const bill = readBill(form);
        const choice = form.elements.choice?.value || '';
        const found = await previewBillMatches(bill);
        if (found.duplicateSession || found.candidates.some(c => c.exact &&
            (c.amount !== bill.total || c.date !== bill.date))) throw new Error('duplicate');
        if (found.candidates.length && !choice) {
          review = bill; matches = found; notice = ''; draw(); return;
        }
        await completeShopping(data.draft.id, bill, choice);
        review = matches = null;
        notice = s('saved');
        window.dispatchEvent(new Event('cashflow:transactions-updated'));
        await refresh();
      }
    } catch (error) {
      notice = s(error.message === 'duplicate' ? 'duplicate' : error.message === 'invalid' ? 'invalid' : 'failed');
      let status = container.querySelector('[role="status"]');
      if (!status) {
        status = document.createElement('p'); status.setAttribute('role', 'status'); form.prepend(status);
      }
      status.textContent = notice;
    } finally { busy = false; }
  };
  await refresh();
}
