import { safeToSpend, checkAffordability, calendarEvents, dayOffset } from './financialPlanning.js';
import { spendingInsights } from './spendingInsights.js';

// Answers to common questions are calculated from the same snapshot as the dashboard.
function languageOf(text, preferred) {
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta';
  if (/\b(enna|evlo|evalo|selavu|selavu|kaasu|saemippu|semippu|mudiyum|vaanga|varum|adutha)\b/i.test(text)) return 'tanglish';
  return preferred === 'ta' ? 'ta' : 'en';
}

function requestedAmount(text) {
  const match = text.match(/(?:₹|rs\.?\s*|inr\s*|\$|usd\s*)\s*(\d[\d,]*(?:\.\d{1,2})?)/i) ||
    text.match(/\b(\d[\d,]*(?:\.\d{1,2})?)\s*(?:rupees|rs\b|ரூபாய்)/i);
  if (!match) return null;
  const value = Math.round(Number(match[1].replace(/,/g, '')) * 100);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function answerFinancialQuestion(text, snapshot, preferred = 'en', planning = null) {
  if (!snapshot || typeof text !== 'string') return null;
  const q = text.toLowerCase();
  // Requests to change records must continue through the existing action flow.
  if (/\b(add|create|delete|remove|edit|update|record|save this|sync|connect|disconnect)\b|சேர்க்க|நீக்க|மாற்ற/.test(q)) return null;
  const lang = languageOf(q, preferred);
  const say = (en, ta, tanglish) => lang === 'ta' ? ta : lang === 'tanglish' ? tanglish : en;
  const money = n => new Intl.NumberFormat('en-IN', { style: 'currency', currency: snapshot.currency,
    maximumFractionDigits: 2, minimumFractionDigits: 0 }).format(n / 100);
  const noPlan = say('Set your monthly income and planned savings in Budgets to calculate a spending limit.',
    'செலவு வரம்பைக் கணக்கிட பட்ஜெட்டில் மாத வருமானத்தையும் திட்டமிட்ட சேமிப்பையும் அமைக்கவும்.',
    'Spending limit calculate panna Budgets-la monthly income and planned savings set pannunga.');
  const amount = requestedAmount(q);
  const requestedCurrency = /₹|\binr\b|\brs\.?\s*\d|ரூபாய்/.test(q) ? 'INR' :
    /\$|\busd\b/.test(q) ? 'USD' : null;
  if (amount !== null && requestedCurrency && requestedCurrency !== snapshot.currency) {
    return say(`Your current view uses ${snapshot.currency}. Please enter the amount in that currency; no exchange rate is available.`,
      `தற்போதைய நாணயம் ${snapshot.currency}. அதே நாணயத்தில் தொகையை உள்ளிடவும். மாற்று விகிதம் கிடைக்கவில்லை.`,
      `Current view ${snapshot.currency}. Andha currency-la amount sollunga; exchange rate available illa.`);
  }
  if (planning) {
    const guide = safeToSpend(planning);
    if (/afford|buy|purchase|வாங்க|vaanga|mudiyum/.test(q) && amount !== null) {
      const result = checkAffordability(amount, guide);
      return say(`${result.level}: ${result.reason} Today’s estimate is ${guide.daily === null ? 'unavailable' : money(guide.daily)}.`,
        `மதிப்பீடு: ${result.level}. ${result.reason}`, `${result.level}: ${result.reason}`);
    }
    if (/safe.to.spend|daily.*limit|how much.*spend.*today|இன்று.*செலவழிக்க|innaikku.*spend/.test(q)) {
      return guide.daily === null ? noPlan : say(
        `Your daily spending estimate is ${money(guide.daily)}, with ${money(guide.reserved)} reserved for commitments and ${guide.daysLeft} days left. This uses ${guide.mode}.`,
        `இன்றைய செலவு மதிப்பீடு ${money(guide.daily)}. ${money(guide.reserved)} கட்டணங்களுக்கு ஒதுக்கப்பட்டுள்ளது.`,
        `Daily estimate ${money(guide.daily)}. Commitments-ku ${money(guide.reserved)} reserve pannirukkom.`);
    }
    if (/calendar|next 30 days|next month.*bills|upcoming commitments/.test(q)) {
      const events = calendarEvents({ ...planning, from: planning.today, to: dayOffset(planning.today, 29) })
        .filter(e => ['payment', 'loan'].includes(e.kind) && e.status !== 'paid');
      return events.length ? 'Upcoming commitments in the next 30 days:\n' +
        events.map(e => e.title + ' · ' + e.date + ' · ' + money(e.amount)).join('\n') : 'No unpaid commitments are scheduled in the next 30 days.';
    }
    if (/spending insights|spending pattern|money leaks|spending score|behaviour|behavior/.test(q)) {
      const s = spendingInsights(planning);
      if (/score/.test(q)) return s.score === null ? 'There is not enough data for a behaviour score.' :
        'Spending behaviour score: ' + s.score + '/100. ' + s.factors.map(f => f.name + ' ' + f.points + '/' + f.max).join(', ') + '. This is a planning indicator.';
      return s.recommendations.length ? s.recommendations.map(r => r.pattern + ' ' + r.why + ' ' + r.action +
        (r.potential != null ? ' Potential reduction: ' + money(r.potential) + '.' : '')).join('\n') :
        'There is not enough recorded evidence for a spending recommendation yet.';
    }
  }
  if (amount !== null && /afford|buy|purchase|வாங்க|vaanga|mudiyum/.test(q)) {
    if (snapshot.remaining === null) return noPlan;
    const left = snapshot.remaining - amount;
    return say(
      `Your recorded monthly budget has ${money(snapshot.remaining)} remaining. This purchase would leave ${money(left)}. ${left < 0 ? 'It exceeds the remaining budget.' : 'It fits the remaining budget, before any unrecorded costs.'}`,
      `இந்த மாத பட்ஜெட்டில் ${money(snapshot.remaining)} மீதம் உள்ளது. இதை வாங்கினால் ${money(left)} மீதமாகும். பதிவு செய்யாத செலவுகள் இதில் சேர்க்கப்படவில்லை.`,
      `Indha month budget-la ${money(snapshot.remaining)} balance irukku. Idhai vaangina ${money(left)} meedham irukkum. Record pannaadha expenses idhula serkkala.`);
  }
  if (/what (is|are|does)|explain|meaning|என்றால்|விளக்க|enna na|enna-nu/.test(q)) {
    if (/\bemi\b|தவணை/.test(q)) return say(
      'An EMI is a scheduled loan payment. On a reducing-balance loan it includes interest and repayment of principal.',
      'EMI என்பது திட்டமிட்ட கடன் தவணை. குறையும் இருப்பு கடனில் வட்டியும் அசல் திருப்பிச் செலுத்துதலும் இதில் அடங்கும்.',
      'EMI na scheduled loan payment. Reducing balance loan-la interest-um principal repayment-um adhulaye irukkum.');
    if (/principal|அசல்|interest|வட்டி/.test(q)) return say(
      'Principal is the amount borrowed or still owed. Interest is the cost of borrowing, usually calculated from the outstanding balance and rate.',
      'அசல் என்பது கடன் பெற்ற அல்லது செலுத்த வேண்டிய தொகை. வட்டி என்பது கடன் செலவு, பொதுவாக நிலுவைத் தொகை மற்றும் விகிதத்தின் அடிப்படையில் கணக்கிடப்படும்.',
      'Principal na borrowed or outstanding amount. Interest na loan borrowing cost, usually balance and rate base-la calculate pannuvanga.');
    if (/tenure|prepayment|காலம்/.test(q)) return say(
      'Tenure is the loan repayment period. Prepayment reduces principal early and may lower future interest, depending on lender terms.',
      'கடன் காலம் என்பது திருப்பிச் செலுத்தும் காலம். முன்கூட்டியே செலுத்துவது அசலைக் குறைத்து வட்டியைக் குறைக்கலாம்.',
      'Tenure na loan repayment period. Early principal payment future interest-a reduce pannalaam, lender terms poruthu.');
  }
  if (/loan|interest|emi|கடன்|வட்டி|kadan/.test(q)) {
    if (!snapshot.loans.length) return say('No active loans are recorded in this currency.', 'இந்த நாணயத்தில் செயலில் உள்ள கடன்கள் பதிவு செய்யப்படவில்லை.', 'Indha currency-la active loan record illa.');
    const rows = snapshot.loans.map(l => `${l.lender}: ${l.remainingInterest === null ? '—' : money(l.remainingInterest)}`).join(', ');
    return say(`Estimated remaining interest by loan is ${rows}. Estimates assume the recorded rate and payment schedule and exclude fees.`,
      `கடன்களின் மீதமுள்ள வட்டி மதிப்பீடு ${rows}. பதிவு செய்த விகிதமும் தவணையும் மாறாது எனக் கருதப்படுகிறது. கட்டணங்கள் சேர்க்கப்படவில்லை.`,
      `Loan-wise remaining interest estimate ${rows}. Saved rate and payment schedule same-a irukkum nu assume pannirukkom; fees include pannala.`);
  }
  if (/bills?|upcoming|next week|வரும்.*(பில்|செலவு)|அடுத்த வார|varum/.test(q)) {
    const rows = snapshot.upcoming.map(p => `${p.title} — ${p.date}: ${money(p.amount)}`).join('\n');
    return rows ? say(`Scheduled payments in the next 7 days, including today:\n${rows}`,
      `இன்றிலிருந்து அடுத்த 7 நாட்களுக்கான திட்டமிட்ட கட்டணங்கள்:\n${rows}`,
      `Innaikku serthu next 7 days scheduled payments:\n${rows}`) :
      say('No unpaid scheduled bills in the next 7 days.', 'அடுத்த 7 நாட்களில் செலுத்த வேண்டிய திட்டமிட்ட பில்கள் இல்லை.', 'Next 7 days unpaid scheduled bills illa.');
  }
  if (/today.*spend|spend.*today|daily.*(limit|spend)|இன்று.*(செலவு|செலவழிக்க)|innaikku/.test(q)) {
    if (snapshot.daily === null) return noPlan;
    return say(`Your estimated daily spending limit is ${money(snapshot.daily)}, based on ${money(snapshot.remaining)} remaining across the rest of this month.`,
      `இந்த மாதம் மீதமுள்ள ${money(snapshot.remaining)} அடிப்படையில் தினசரி செலவு மதிப்பீடு ${money(snapshot.daily)}.`,
      `Meedhi budget ${money(snapshot.remaining)} vechu daily spending estimate ${money(snapshot.daily)}.`);
  }
  if (/sav(e|ing|ings)|சேமி|semippu|saemippu/.test(q)) {
    const top = snapshot.categories[0];
    if (amount !== null && snapshot.plannedSavings !== null && amount > snapshot.plannedSavings) {
      const gap = amount - snapshot.plannedSavings;
      return say(`To reach ${money(amount)} in planned savings, you would need ${money(gap)} more than your current target. ${top ? `Review your ${top.name} spending of ${money(top.amount)} for possible reductions.` : 'Record spending first to identify possible reductions.'} Next month may differ from this month.`,
        `${money(amount)} சேமிக்க தற்போதைய இலக்கைவிட ${money(gap)} கூடுதலாக ஒதுக்க வேண்டும். ${top ? `${top.name} செலவு ${money(top.amount)} என்பதைப் பரிசீலிக்கவும்.` : ''} அடுத்த மாத செலவு மாறலாம்.`,
        `${money(amount)} save panna current target-a vida ${money(gap)} extra venum. ${top ? `${top.name} spending ${money(top.amount)} review pannunga.` : ''} Next month expenses maaralaam.`);
    }
    return say(`Recorded income minus expenses this month is ${money(snapshot.netCashFlow)}. ${snapshot.plannedSavings === null ? 'No savings target is set.' : `Your planned savings are ${money(snapshot.plannedSavings)}.`} ${top ? `Review ${top.name}, your largest spending category at ${money(top.amount)}, when planning cuts.` : 'There is no recorded spending category to review yet.'} This is cash flow, not a savings-account balance.`,
      `இந்த மாத வருமானம் கழித்த செலவு ${money(snapshot.netCashFlow)}. ${snapshot.plannedSavings === null ? 'சேமிப்பு இலக்கு அமைக்கப்படவில்லை.' : `திட்டமிட்ட சேமிப்பு ${money(snapshot.plannedSavings)}.`} ${top ? `அதிக செலவுள்ள பிரிவு ${top.name} (${money(top.amount)}).` : ''} இது கணக்கு இருப்பு அல்ல.`,
      `Indha month income minus expenses ${money(snapshot.netCashFlow)}. ${snapshot.plannedSavings === null ? 'Savings target set pannala.' : `Planned savings ${money(snapshot.plannedSavings)}.`} ${top ? `Highest spending ${top.name} ${money(top.amount)}; inga cuts review pannalaam.` : ''} Idhu cash flow estimate, bank balance illa.`);
  }
  if (/where.*(spend|spending)|categor|அதிக.*செலவு|entha.*selavu/.test(q)) {
    const top = snapshot.categories[0];
    return top ? say(`Your largest recorded expense category this month is ${top.name} at ${money(top.amount)}.`,
      `இந்த மாதம் அதிக செலவுள்ள பிரிவு ${top.name}, ${money(top.amount)}.`,
      `Indha month highest expense category ${top.name}, ${money(top.amount)}.`) :
      say('No expenses recorded this month yet.', 'இந்த மாத செலவுகள் இன்னும் பதிவு செய்யப்படவில்லை.', 'Indha month expenses innum record pannala.');
  }
  if (/spend|spent|expense|செலவு|selavu/.test(q) && /month|மாத|month-la|maasam/.test(q)) {
    return say(`You recorded ${money(snapshot.expenses)} in expenses this month and ${money(snapshot.income)} in income.`,
      `இந்த மாதம் பதிவு செய்த செலவு ${money(snapshot.expenses)}, வருமானம் ${money(snapshot.income)}.`,
      `Indha month recorded expenses ${money(snapshot.expenses)}, income ${money(snapshot.income)}.`);
  }
  if (/income|earn|வருமானம்|sambalam/.test(q) && /month|மாத|maasam/.test(q)) {
    return say(`Your recorded income this month is ${money(snapshot.income)}.`,
      `இந்த மாதம் பதிவு செய்த வருமானம் ${money(snapshot.income)}.`,
      `Indha month recorded income ${money(snapshot.income)}.`);
  }
  return null;
}
