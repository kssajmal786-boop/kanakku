import { getDB } from './db.js';
import { validateLoan } from './loanEngine.js';

export async function getLoans(currency) {
  return (await getDB().loans.where('currency').equals(currency).toArray())
    .filter(loan => !loan.archivedAt);
}

export async function saveLoan(loan) {
  if (!validateLoan(loan) || !loan.currency) throw new Error('Invalid loan');
  const id = loan.id || 'loan_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
  await getDB().loans.put({ ...loan, id, updatedAt: new Date().toISOString() });
  return id;
}

export async function archiveLoan(id) {
  return getDB().loans.update(id, { archivedAt: new Date().toISOString() });
}
