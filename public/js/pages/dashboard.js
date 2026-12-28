import { getLang, t } from '../i18n.js';
import { getState } from '../store.js';
import { getCurrentCurrency, formatCurrency } from '../services/currency.js';
import { getFinancialOverview } from '../services/financialOverview.js';
import { getDashboardData } from '../services/dashboardService.js';

const labels = {
  en: { title: 'Financial overview', income: 'Income this month', expenses: 'Expenses this month',
    cash: 'Net cash flow', savings: 'Planned savings', remaining: 'Remaining spending budget',
    daily: 'Estimated daily limit', trend: 'Monthly spending trend', categories: 'Spending by category',
    upcoming: 'Bills in the next 7 days', loans: 'Loan summary', outstanding: 'Outstanding principal',
    budget: 'Budget status', recent: 'Recent transactions', empty: 'No records yet.',
    unset: 'Set up your monthly plan', cashNote: 'Recorded income minus expenses. Savings account balances are not tracked.',
    signals: 'Financial signals', all: 'View all', noScore: 'No signals yet.' },
  ta: { title: 'நிதி கண்ணோட்டம்', income: 'இந்த மாத வருமானம்', expenses: 'இந்த மாத செலவு',
    cash: 'நிகர பணப்புழக்கம்', savings: 'திட்டமிட்ட சேமிப்பு', remaining: 'மீதமுள்ள செலவு பட்ஜெட்',
    daily: 'தினசரி செலவு மதிப்பீடு', trend: 'மாதாந்திர செலவு போக்கு', categories: 'பிரிவு வாரியான செலவு',
    upcoming: 'அடுத்த 7 நாட்களின் கட்டணங்கள்', loans: 'கடன் சுருக்கம்', outstanding: 'மீதமுள்ள அசல்',
    budget: 'பட்ஜெட் நிலை', recent: 'சமீபத்திய பரிவர்த்தனைகள்', empty: 'பதிவுகள் இல்லை.',
    unset: 'மாதத் திட்டத்தை அமைக்கவும்', cashNote: 'பதிவு செய்த வருமானம் கழித்த செலவு. சேமிப்புக் கணக்கு இருப்பு கணக்கிடப்படவில்லை.',
    signals: 'நிதி அறிகுறிகள்', all: 'அனைத்தையும் காண்க', noScore: 'அறிகுறிகள் இல்லை.' },
};
const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const money = n => formatCurrency(n / 100);

export async function renderDashboard(container) {
  container.innerHTML = '<div class="section skeleton" style="height:180px"></div>';
  try {
    const [d, legacy] = await Promise.all([
      getFinancialOverview(getCurrentCurrency().code), getDashboardData().catch(() => null)
    ]);
    const l = labels[getLang()] || labels.en;
    const card = (title, value, note = '') => `<div class="console-stat-card">
      <div class="console-eyebrow">${escape(title)}</div><div class="console-stat-value currency">${escape(value)}</div>
      ${note ? `<p class="text-xs text-muted">${escape(note)}</p>` : ''}</div>`;
    const panel = (title, body, link = '') => `<section class="console-panel overview-panel">
      <div class="console-panel-header"><span class="console-panel-title">${escape(title)}</span>${link}</div>
      ${body || `<p class="text-sm text-muted">${escape(l.empty)}</p>`}</section>`;
    const link = (path, text) => `<a class="section-link" href="#/${path}">${escape(text)}</a>`;
    const row = (name, value) => `<div class="overview-row"><span>${escape(name)}</span><strong>${escape(value)}</strong></div>`;
    const maxTrend = Math.max(1, ...d.trend.map(m => m.expenses));
    const trend = d.trend.map(m => `<div class="overview-bar-row"><span>${escape(m.month)}</span>
      <div class="overview-track"><div style="width:${100 * m.expenses / maxTrend}%"></div></div>
      <strong>${escape(money(m.expenses))}</strong></div>`).join('');
    const categories = d.categories.slice(0, 6).map(c => {
      const label = t('transactions.categories.' + c.name);
      return row(label.startsWith('transactions.') ? c.name : label, money(c.amount)) +
        `<div class="overview-track"><div style="width:${d.expenses ? 100 * c.amount / d.expenses : 0}%"></div></div>`;
    }).join('');
    const upcoming = d.upcoming.map(p => row(p.title + ' · ' + p.date, money(p.amount))).join('');
    const loans = d.loans.map(p => row(p.lender, money(p.outstanding))).join('');
    const budget = (d.remaining === null ? `<p class="text-sm text-muted">${escape(l.unset)}</p>` :
      row(l.remaining, money(d.remaining)) + row(l.daily, money(d.daily ?? 0))) +
      d.limits.map(b => row(b.category + ' · ' + Math.round(b.ratio * 100) + '%', money(b.spent) + ' / ' + money(b.limit))).join('');
    const recent = d.recent.map(p => row((p.merchant || p.description || t('nav.transactions')) + ' · ' +
      String(p.date).slice(0, 10), (p.type === 'income' ? '+' : p.type === 'expense' ? '−' : '') + money(p.amount))).join('');
    const signals = (legacy ? row(t('dashboard.financialScore'), legacy.financialScore + ' / 100') : '') +
      (legacy?.healthFactors || []).map(f => row(f.label, f.detail)).join('');
    container.innerHTML = `
      <div class="section"><p class="text-sm text-muted">${escape(getState('user')?.name || '')} · ${escape(d.month)}</p>
        <h1 class="text-xl font-bold">${escape(l.title)}</h1></div>
      <div class="section console-stat-grid">
        ${card(l.income, money(d.income))}${card(l.expenses, money(d.expenses))}
        ${card(l.cash, money(d.netCashFlow), l.cashNote)}
        ${card(l.savings, d.plannedSavings === null ? '—' : money(d.plannedSavings))}
      </div>
      <div class="section overview-grid">
        ${panel(l.budget, budget, link('budgets', t('nav.budgets')))}
        ${panel(l.upcoming, upcoming, link('budgets', l.all))}
        ${panel(l.trend, trend)}
        ${panel(l.categories, categories)}
        ${panel(l.loans, (d.loans.length ? row(l.outstanding, money(d.loanOutstanding)) : '') + loans, link('loans', t('nav.loans')))}
        ${panel(l.recent, recent, link('transactions', l.all))}
      </div>
      <details class="section console-panel"><summary>${escape(l.signals)}</summary>
        ${signals || `<p class="text-sm text-muted">${escape(l.noScore)}</p>`}</details>
      <div class="section">${link('shopping', t('nav.shopping'))}</div>`;
  } catch {
    container.innerHTML = '<div class="empty-state"><p>Could not load the financial overview.</p><button class="btn btn-secondary" id="overview-retry">Retry</button></div>';
    container.querySelector('#overview-retry')?.addEventListener('click', () => renderDashboard(container));
  }
}

if (typeof window !== 'undefined' && !window._dashboardTxnListenerAttached) {
  window._dashboardTxnListenerAttached = true;
  window.addEventListener('cashflow:transactions-updated', () => {
    const container = document.getElementById('main-content');
    if (container && ['', '#', '#/', '#/dashboard'].includes(window.location.hash)) renderDashboard(container);
  });
}
