// Imported names are displayed only after extraction from the original alert
// or an explicit edit. Older inferred labels may describe the bank or purpose.
export function knownParty(transaction) {
  const imported = [transaction.source, ...(transaction.sources || [])].some(s => s === 'gmail' || s === 'sms');
  if (imported && transaction.metadata?.sourceFactsVersion !== 1 && !transaction.metadata?.partyEdited) return null;
  return transaction.merchant || null;
}

export function partyLabel(transaction) {
  return knownParty(transaction) || (transaction.type === 'income' ? 'Sender not provided'
    : transaction.type === 'transfer' ? 'Bank transfer' : 'Payee not provided');
}
