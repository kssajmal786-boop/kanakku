import { getCurrentCurrency } from '../services/currency.js';
import { getPlanningData } from '../services/planningStore.js';
import { spendingInsights } from '../services/spendingInsights.js';
import { escapeText as esc, currencyText as money } from '../services/planningView.js';

const name = s => String(s || 'other').replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
const card = (title, value) => `<div class="console-stat-card"><span>${esc(title)}</span><strong>${esc(value)}</strong></div>`;
const panel = (title, body) => `<section class="console-panel simple-money-panel"><h2 class="console-panel-title">${esc(title)}</h2>${body}</section>`;
const row = (label, value) => `<div class="simple-money-row"><strong>${esc(label)}</strong><strong>${esc(value)}</strong></div>`;

export async function renderInsights(container) {
  try {
    const data = await getPlanningData(getCurrentCurrency().code);
    const s = spendingInsights(data);
    let chart = 'categories';
    function draw() {
      const rows = chart === 'categories' ? s.categories : s.weekly;
      const max = Math.max(1, ...rows.map(r => r.amount));
      const bars = rows.map(r => `<button type="button" class="insight-bar" data-insight-row="${esc(r.name)}">
        <span>${esc(chart === 'categories' ? name(r.name) : 'Days ' + ((Number(r.name) - 1) * 7 + 1) + '–' + Number(r.name) * 7)}</span>
        <span class="overview-track"><span style="width:${Math.round(r.amount / max * 100)}%"></span></span>
        <strong>${esc(money(r.amount))}</strong></button>`).join('');
      container.innerHTML = `<div class="simple-dashboard planning-page">
        <header class="simple-dashboard-header"><div><h1 class="text-xl font-bold">Spending Insights</h1>
          <p class="text-sm text-muted">Recorded expenses · ${esc(s.month)}</p></div></header>
        <section class="console-panel simple-money-panel"><div class="budget-cards">
          ${card('Spent this month', money(s.spending))}${card('Daily average', money(s.dailyAverage))}
          ${card('Transactions', s.count)}${card('Average transaction', money(s.average))}</div>
          ${row('Highest category', s.highestCategory ? name(s.highestCategory.name) + ' · ' + money(s.highestCategory.amount) : 'No records')}
          ${row('Highest spending day', s.highestDay ? s.highestDay.name + ' · ' + money(s.highestDay.amount) : 'No records')}</section>
        ${panel('Spending chart', `<div class="budget-actions">
          <button class="btn ${chart === 'categories' ? 'btn-primary' : 'btn-secondary'}" data-chart="categories">Categories</button>
          <button class="btn ${chart === 'weeks' ? 'btn-primary' : 'btn-secondary'}" data-chart="weeks">Weeks</button></div>
          ${bars || '<p>No spending recorded.</p>'}<p role="status" id="chart-detail"></p>`)}
        ${panel('Month comparison', `<p class="text-sm text-muted">Compares the same number of days in each month using recorded expenses.</p>
          ${s.history.some(h => h.count) ? s.history.map(h => row(h.month + ' · full recorded month', money(h.amount))).join('') :
            '<p>Not enough previous monthly records for a comparison.</p>'}
          ${s.comparisons.map(c => row(name(c.name), c.percent === null ? 'No prior comparison' :
            (c.percent > 0 ? '+' : '') + c.percent + '% · ' + money(c.change))).join('')}
          ${s.comparisons.filter(c => c.average !== null).map(c => row(name(c.name) + ' · prior comparable average', money(c.average))).join('')}`)}
        ${panel('Spending patterns', `${row('Weekdays', money(s.weekday))}${row('Weekends', money(s.weekend))}
          <p class="text-sm text-muted">Totals depend on how many weekdays and weekend days have elapsed.</p>
          ${s.merchants.map(m => row(m.name + ' · ' + m.count + ' purchases', money(m.amount))).join('') || '<p>No repeated named merchants yet.</p>'}`)}
        ${panel('Money Leaks', `<p class="text-sm text-muted">Categories with at least three purchases at or below the median transaction size.</p>
          ${s.leaks.map(l => row(name(l.name) + ' · ' + l.count + ' purchases', money(l.amount)) +
            `<p>Reducing these purchases by 20% could save about ${esc(money(l.potential))} for this period.</p>`).join('') ||
            '<p>No qualifying repeated small purchases yet.</p>'}`)}
        ${panel('Personalized recommendations', s.recommendations.map(r => `<div class="insight-recommendation">
          <strong>${esc(r.pattern)}</strong><p>${esc(r.why)}</p><p>${esc(r.action)}</p>
          ${r.potential != null ? `<p>Potential reduction · ${esc(money(r.potential))}</p>` : ''}</div>`).join('') ||
          '<p>More recorded spending history is needed to identify a pattern.</p>')}
        ${panel('Spending behaviour score', `<div class="daily-limit-amount">${s.score === null ? 'Insufficient data' : s.score + ' / 100'}</div>
          <p class="text-sm text-muted">An equal-weight average of available factors. At least two are required.
          This is a planning indicator, not a credit score.</p>
          ${s.factors.map(f => row(f.name, f.points + ' / ' + f.max) + `<p class="text-sm text-muted">${esc(f.detail)}</p>`).join('')}`)}
      </div>`;
    }
    container.onclick = event => {
      const tab = event.target.closest('[data-chart]');
      if (tab) { chart = tab.dataset.chart; draw(); return; }
      const bar = event.target.closest('[data-insight-row]');
      if (!bar) return;
      const r = (chart === 'categories' ? s.categories : s.weekly).find(x => x.name === bar.dataset.insightRow);
      container.querySelector('#chart-detail').textContent = r ? r.count + ' transactions · ' + money(r.amount) : '';
    };
    draw();
  } catch {
    container.innerHTML = '<section class="console-panel"><p>Insights could not be loaded.</p><button class="btn btn-secondary">Retry</button></section>';
    container.querySelector('button').onclick = () => renderInsights(container);
  }
}
