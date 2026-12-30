import { getLang, t } from '../i18n.js';
import { getState } from '../store.js';
import { getCurrentCurrency, formatCurrency } from '../services/currency.js';
import { getFinancialOverview } from '../services/financialOverview.js';
import { getDashboardData } from '../services/dashboardService.js';
import { partyLabel } from '../services/transactionParty.js';
import { getPlanningData } from '../services/planningStore.js';
import { safePanel, bindSafePanel, reminderBanner, recordReminderDisplay } from '../services/planningView.js';

const labels = {
  en: {
    title: 'Dashboard', today: 'Spent today', salary: 'Salary received this month',
    remaining: 'Remaining this month', otherIncome: 'Other income', balanceNote: 'All recorded income minus expenses.',
    daily: 'Daily spending limit', left: 'Left to spend today', spent: 'Spent today',
    guide: 'Estimate from received income, after scheduled bills and planned savings, spread over the days left this month.',
    noIncome: 'Record income to calculate your daily limit.', addIncome: 'Add salary', addExpense: 'Add expense',
    subscriptions: 'Subscriptions', noSubscriptions: 'No subscriptions scheduled yet.',
    addSubscription: 'Add subscription', lastCharge: 'Last charge', manage: 'Manage', loans: 'Loans', noLoans: 'No loans added yet.',
    addLoan: 'View loans', outstanding: 'Outstanding', next: 'Next due', noDate: 'No upcoming date',
    shopping: 'Shopping calculator', shoppingNote: 'Track items and review a bill before saving.',
    open: 'Open calculator', details: 'More financial details', trend: 'Monthly spending trend',
    categories: 'Spending by category', recent: 'Recent transactions', budgets: 'Open budgets',
    all: 'View all', empty: 'No records yet.', signals: 'Financial signals',
    reserve: 'Scheduled bills and savings are reserved for the daily estimate. Link paid bills to transactions in Budgets to avoid counting them twice.'
  },
  ta: {
    title: 'முகப்புப் பலகை', today: 'இன்றைய செலவு', salary: 'இந்த மாதம் பெற்ற சம்பளம்',
    remaining: 'இந்த மாதம் மீதம்', otherIncome: 'பிற வருமானம்', balanceNote: 'பதிவு செய்த வருமானம் கழித்து செலவுகள்.',
    daily: 'தினசரி செலவு வரம்பு', left: 'இன்று செலவிட மீதம்', spent: 'இன்றைய செலவு',
    guide: 'பெற்ற வருமானத்திலிருந்து திட்டமிட்ட கட்டணங்கள் மற்றும் சேமிப்பைக் கழித்து மீதமுள்ள நாட்களுக்கான மதிப்பீடு.',
    noIncome: 'தினசரி வரம்பைக் கணக்கிட வருமானத்தைப் பதிவு செய்யவும்.', addIncome: 'சம்பளம் சேர்', addExpense: 'செலவு சேர்',
    subscriptions: 'சந்தாக்கள்', noSubscriptions: 'சந்தா அட்டவணைகள் இல்லை.',
    addSubscription: 'சந்தா சேர்', lastCharge: 'கடைசி கட்டணம்', manage: 'நிர்வகி', loans: 'கடன்கள்', noLoans: 'கடன்கள் சேர்க்கப்படவில்லை.',
    addLoan: 'கடன்களைக் காண்க', outstanding: 'மீதமுள்ள தொகை', next: 'அடுத்த தேதி', noDate: 'அடுத்த தேதி இல்லை',
    shopping: 'ஷாப்பிங் கணக்கீடு', shoppingNote: 'பொருட்களைக் கணக்கிட்டு ரசீதைச் சரிபார்க்கவும்.',
    open: 'கணக்கீட்டைத் திற', details: 'மேலும் நிதி விவரங்கள்', trend: 'மாதாந்திர செலவு',
    categories: 'பிரிவு வாரியான செலவு', recent: 'சமீபத்திய பரிவர்த்தனைகள்', budgets: 'பட்ஜெட்டைத் திற',
    all: 'அனைத்தையும் காண்க', empty: 'பதிவுகள் இல்லை.', signals: 'நிதி அறிகுறிகள்',
    reserve: 'தினசரி மதிப்பீட்டில் திட்டமிட்ட கட்டணங்களும் சேமிப்பும் ஒதுக்கப்படுகின்றன. செலுத்திய கட்டணங்களைப் பட்ஜெட்டில் இணைக்கவும்.'
  }
};
const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const money = n => formatCurrency(n / 100);
const link = (path, text, primary = false) =>
  `<a class="${primary ? 'btn btn-primary' : 'section-link'}" href="#/${escape(path)}">${escape(text)}</a>`;

export async function renderDashboard(container) {
  container.innerHTML = '<div class="section skeleton" style="height:180px"></div>';
  try {
    const currency = getCurrentCurrency().code;
    const [d, planning] = await Promise.all([getFinancialOverview(currency), getPlanningData(currency)]);
    const reminders = reminderBanner(planning);
    const l = labels[getLang()] || labels.en;
    const guide = d.spendingGuide;
    const card = (title, value, note = '', featured = false) => `<div class="money-card ${featured ? 'money-card-featured' : ''}">
      <span class="money-card-label">${escape(title)}</span><strong class="money-card-value">${escape(value)}</strong>
      ${note ? `<span class="money-card-note">${escape(note)}</span>` : ''}</div>`;
    const row = (name, value, note = '') => `<div class="simple-money-row"><div><strong>${escape(name)}</strong>
      ${note ? `<span>${escape(note)}</span>` : ''}</div><strong>${escape(value)}</strong></div>`;
    const panel = (title, body, action = '') => `<section class="console-panel simple-money-panel">
      <div class="console-panel-header"><h2 class="console-panel-title">${escape(title)}</h2>${action}</div>${body}</section>`;
    const empty = text => `<p class="text-sm text-muted">${escape(text)}</p>`;
    const subscriptions = d.subscriptions.slice(0, 4).map(p => row(p.title, money(p.amount),
      [p.lastCharge ? l.lastCharge + ' · ' + p.lastCharge.date : '',
        p.nextDate ? l.next + ' · ' + p.nextDate : l.noDate].filter(Boolean).join(' · '))).join('') +
      d.subscriptionCharges.slice(0, Math.max(0, 4 - d.subscriptions.length)).map(p =>
        row(p.title, money(p.amount), l.lastCharge + ' · ' + p.date)).join('');
    const loans = d.loans.slice(0, 4).map(p => row(p.lender, money(p.outstanding),
      [l.outstanding, p.nextDate ? l.next + ' · ' + p.nextDate : ''].filter(Boolean).join(' · '))).join('');
    const trend = d.trend.map(m => row(m.month, money(m.expenses))).join('');
    const categories = d.categories.slice(0, 6).map(c => {
      const name = t('transactions.categories.' + c.name);
      return row(name.startsWith('transactions.') ? c.name : name, money(c.amount));
    }).join('');
    const recent = d.recent.map(p => row(p.source === 'gmail' || p.source === 'sms' || p.sources?.some(s => s === 'gmail' || s === 'sms')
      ? partyLabel(p) : p.merchant || p.description || t('nav.transactions'),
      (p.type === 'income' ? '+' : p.type === 'expense' ? '−' : '') + money(p.amount),
      String(p.date).slice(0, 10))).join('');
    const progress = guide.dailyLimit ? Math.min(100, 100 * d.todayExpenses / guide.dailyLimit) : d.todayExpenses ? 100 : 0;
    const monthName = new Date(d.month + '-01T12:00:00').toLocaleDateString(getLang() === 'ta' ? 'ta-IN' : 'en-IN',
      { month: 'long', year: 'numeric' });
    container.innerHTML = `<div class="simple-dashboard">
      <header class="simple-dashboard-header"><div><p class="text-sm text-muted">${escape(getState('user')?.name || '')} · ${escape(monthName)}</p>
        <h1 class="text-xl font-bold">${escape(l.title)}</h1></div>${link('transactions?add=expense&from=dashboard', l.addExpense, true)}</header>
      <section class="money-cards" aria-label="${escape(l.title)}">
        ${card(l.remaining, money(d.netCashFlow), l.balanceNote, true)}
        ${card(l.today, money(d.todayExpenses))}
        ${card(l.salary, money(d.salaryReceived), d.income > d.salaryReceived ? l.otherIncome + ' · ' + money(d.income - d.salaryReceived) : '')}
      </section>
      ${d.salaryReceived === 0 ? `<div class="dashboard-salary-action">${link('transactions?add=salary&from=dashboard', l.addIncome)}</div>` : ''}
      ${reminders.html}
      ${safePanel(planning)}
      <div class="budget-actions">${link('calendar', 'Financial Calendar')} · ${link('insights', 'Spending Insights')}</div>
      <div class="simple-dashboard-columns">
        ${panel(l.subscriptions, subscriptions || empty(l.noSubscriptions),
          link(d.subscriptions.length ? 'budgets' : 'budgets?add=subscription', d.subscriptions.length ? l.manage : l.addSubscription))}
        ${panel(l.loans, loans || empty(l.noLoans), link('loans', d.loans.length ? l.manage : l.addLoan))}
      </div>
      <details class="console-panel simple-money-panel" id="dashboard-details"><summary>${escape(l.details)}</summary>
        <div class="simple-detail-grid">${panel(l.trend, trend)}${panel(l.categories, categories || empty(l.empty))}
        ${panel(l.recent, recent || empty(l.empty), link('transactions', l.all))}
        ${panel(l.budgets, empty(l.reserve), link('budgets', l.manage))}
        <section class="console-panel simple-money-panel" id="dashboard-signals"><h2 class="console-panel-title">${escape(l.signals)}</h2></section>
        </div></details>
      ${panel(l.shopping, `<p class="money-help">${escape(l.shoppingNote)}</p>`, link('shopping', l.open, true))}
    </div>`;
    bindSafePanel(container, planning, () => renderDashboard(container));
    recordReminderDisplay(container, planning, reminders.due);
    const details = container.querySelector('#dashboard-details');
    let signalsLoaded = false;
    details?.addEventListener('toggle', async () => {
      if (!details.open || signalsLoaded) return;
      signalsLoaded = true;
      const target = details.querySelector('#dashboard-signals');
      const data = await getDashboardData().catch(() => null);
      target.innerHTML += data
        ? row(l.signals, data.financialScore + ' / 100') + (data.healthFactors || []).map(f => row(f.label, f.detail)).join('')
        : empty(l.empty);
    });
  } catch {
    container.innerHTML = '<div class="empty-state"><p>Could not load the dashboard.</p><button class="btn btn-secondary" id="overview-retry">Retry</button></div>';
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
