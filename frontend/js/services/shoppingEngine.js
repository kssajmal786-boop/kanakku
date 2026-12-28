import { parseAmount, validDay } from './budgetEngine.js';
import { findReceiptTotal } from './receiptTotals.js';

export const normalizeMerchant = value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');

export function shoppingTotals(items, discount = 0, tax = 0) {
  if (!Number.isSafeInteger(discount) || discount < 0 || !Number.isSafeInteger(tax) || tax < 0) {
    throw new Error('Invalid adjustments');
  }
  const lines = items.map(item => {
    if (!String(item.name || '').trim() || !Number.isFinite(item.quantity) || item.quantity <= 0 ||
        item.quantity > 100000 || !Number.isSafeInteger(item.unitPrice) || item.unitPrice < 0) {
      throw new Error('Invalid item');
    }
    const total = Math.round(item.quantity * item.unitPrice);
    if (!Number.isSafeInteger(total)) throw new Error('Invalid item total');
    return { ...item, total };
  });
  const subtotal = lines.reduce((sum, item) => sum + item.total, 0);
  const total = subtotal - discount + tax;
  if (!Number.isSafeInteger(subtotal) || !Number.isSafeInteger(total) || discount > subtotal || total < 0) {
    throw new Error('Invalid total');
  }
  return { lines, subtotal, discount, tax, total };
}

export function shoppingWarning(total, budget) {
  if (!Number.isSafeInteger(budget) || budget <= 0) return null;
  if (total > budget) return 'exceeded';
  if (total >= budget) return 'reached';
  if (total >= budget * 0.9) return 'high';
  if (total >= budget * 0.75) return 'near';
  return null;
}

// A compact comparison hint for repeated OCR text. It is not a bill ID.
export function billFingerprint(text) {
  const normalized = String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!normalized) return null;
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i++) hash = Math.imul(hash ^ normalized.charCodeAt(i), 16777619);
  return hash.toString(16) + ':' + normalized.length;
}

export function billKeys(bill) {
  const merchant = normalizeMerchant(bill.merchant);
  const number = normalizeMerchant(bill.billNumber);
  return [
    merchant && number && validDay(bill.date) ? 'number:' + merchant + ':' + bill.date.slice(0, 4) + ':' + number : null,
    bill.fingerprint && merchant && validDay(bill.date) && Number.isSafeInteger(bill.total)
      ? 'ocr:' + bill.fingerprint + ':' + merchant + ':' + bill.date + ':' + bill.total : null
  ].filter(Boolean);
}

/** Extract editable candidates from common receipt lines. Unknown fields stay blank. */
export function parseBillDetails(text) {
  const lines = String(text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const result = { items: [], subtotal: null, discount: null, tax: null, total: null,
    billNumber: '', fingerprint: billFingerprint(text) };
  let taxParts = 0;
  let hasTaxParts = false;
  const lastAmount = line => {
    const matches = [...line.matchAll(/\d[\d,]*(?:\.\d{1,2})?/g)]
      .filter(match => line[match.index + match[0].length] !== '%');
    return matches.length ? parseAmount(matches.at(-1)[0].replace(/,/g, '')) : null;
  };
  for (const line of lines) {
    const number = line.match(/^(?:bill|invoice|receipt)\s*(?:no\.?|number|#)\s*[:#-]?\s*([a-z0-9/-]+)/i);
    if (number) { result.billNumber = number[1]; continue; }
    if (/^(?:sub\s*total|items?\s*total)\b/i.test(line)) { result.subtotal = lastAmount(line); continue; }
    if (/^(?:discount|less\s+discount|disc\b)/i.test(line)) { result.discount = lastAmount(line); continue; }
    if (/^(?:total\s+tax|tax\s+total|tax\b)/i.test(line)) { result.tax = lastAmount(line); continue; }
    if (/^(?:cgst|sgst|igst)\b/i.test(line)) {
      const amount = lastAmount(line);
      if (amount !== null) { taxParts += amount; hasTaxParts = true; }
      continue;
    }
    if (/^(?:grand\s*total|net\s*amount|amount\s*paid|total\s*(?:payable|amount)?\b|bill\s*amount)/i.test(line)) {
      continue;
    }
    if (/^(?:cash|change|balance|payment|paid|upi|card|gst|date|time|invoice|receipt|bill|thank|round|qty|quantity)\b/i.test(line)) continue;
    const item = line.match(/^(.+?)\s+(\d+(?:\.\d{1,3})?)\s*[x@*]\s*(?:₹|rs\.?\s*)?(\d[\d,]*(?:\.\d{1,2})?)(?:\s+\d[\d,]*\.\d{2})?\s*$/i);
    const simple = line.match(/^(.+?)\s+(?:₹|rs\.?\s*)?(\d[\d,]*\.\d{2})\s*$/i);
    if (item) {
      const unitPrice = parseAmount(item[3].replace(/,/g, ''));
      const quantity = Number(item[2]);
      if (unitPrice !== null && quantity > 0) result.items.push({ name: item[1].trim(), quantity, unitPrice });
    } else if (simple) {
      const unitPrice = parseAmount(simple[2].replace(/,/g, ''));
      if (unitPrice !== null) result.items.push({ name: simple[1].trim(), quantity: 1, unitPrice });
    }
  }
  if (result.tax === null && hasTaxParts) result.tax = taxParts;
  result.total = findReceiptTotal(text);
  return result;
}

export function findBillMatches(bill, transactions, sessions) {
  const keys = billKeys(bill);
  const matchesKeys = other => billKeys(other).some(key => keys.includes(key));
  const duplicateSession = sessions.some(s => s.status === 'completed' && s.id !== bill.sessionId &&
    s.currency === bill.currency && matchesKeys(s.bill || {}));
  const candidates = transactions.filter(t => !t.deletedAt && t.type === 'expense' && (t.currency || 'INR') === bill.currency)
    .map(t => {
      const exact = matchesKeys({ ...(t.metadata || {}), merchant: t.merchant, date: String(t.date).slice(0, 10), total: t.amount });
      const possible = normalizeMerchant(t.merchant) === normalizeMerchant(bill.merchant) &&
        String(t.date).slice(0, 10) === bill.date && t.amount === bill.total;
      return exact || possible ? { id: t.id, merchant: t.merchant, date: String(t.date).slice(0, 10), amount: t.amount, exact } : null;
    }).filter(Boolean);
  return { duplicateSession, candidates };
}
