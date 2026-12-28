import { parseAmount } from './budgetEngine.js';

// Return an explicitly labelled bill total in minor units, or null when unclear.
export function findReceiptTotal(text) {
  const lines = String(text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const labels = [
    /^grand\s*total\b/i,
    /^(?:net\s*(?:amount|total)|total\s*(?:payable|due)|amount\s*(?:due|payable))\b/i,
    /^(?:total\s*amount|bill\s*amount|amount\s*paid)\b/i,
    /^total\b/i
  ];
  for (const label of labels) {
    let found = null;
    for (let i = 0; i < lines.length; i++) {
      const match = lines[i].match(label);
      if (!match) continue;
      let rest = lines[i].slice(match[0].length);
      if (/^total\b/i.test(match[0]) && /^\s*(?:tax|gst|items?|qty|quantity|discount|savings?)\b/i.test(rest)) continue;
      if (!/\d/.test(rest) && i + 1 < lines.length &&
          /^(?:₹|rs\.?|inr)?\s*[\d,]+(?:\.\d{1,2})?\s*$/i.test(lines[i + 1])) rest = lines[i + 1];
      const numbers = [...rest.matchAll(/\d[\d,]*(?:\.\d{1,2})?/g)]
        .filter(m => !/^\s*%/.test(rest.slice(m.index + m[0].length)));
      if (numbers.length !== 1 || /^\s*(?:items?|qty|quantity)\b/i.test(
        rest.slice(numbers[0].index + numbers[0][0].length))) continue;
      const value = parseAmount(numbers.at(-1)[0].replace(/,/g, ''));
      if (value !== null && value > 0) found = value;
    }
    if (found !== null) return found;
  }
  return null;
}
