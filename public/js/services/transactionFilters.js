/** Filter the displayed transactions without changing stored records. */
export function isRefundTransaction(transaction) {
  return transaction.type === 'refund' || transaction.category === 'refund' ||
    ['refund', 'reversal'].includes(transaction.metadata?.smsTransactionKind);
}

export function filterTransactionView(transactions, { source = 'all', dateFrom = '', dateTo = '', type = 'all' } = {}) {
  return transactions.filter(transaction => {
    if (type === 'refund' ? !isRefundTransaction(transaction) : type !== 'all' && transaction.type !== type) return false;
    const sources = (transaction.sources?.length ? transaction.sources : [transaction.source])
      .map(value => String(value ?? '').toLowerCase());
    if (source === 'both' && !(sources.includes('gmail') && sources.includes('sms'))) return false;
    if (source !== 'all' && source !== 'both' && !sources.includes(source.toLowerCase())) return false;
    if (dateFrom || dateTo) {
      const day = String(transaction.date ?? '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
      if (dateFrom && day < dateFrom) return false;
      if (dateTo && day > dateTo) return false;
    }
    return true;
  });
}

