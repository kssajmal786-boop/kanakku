import {
  extractCounterparty, extractTransactionAmount, extractExplicitReference,
  factualDescription, hasDirectionEvidence,
} from '../../src/parsers/transactionFacts';
import { groundEmailTransactions, parseEmail } from '../../src/parsers/email.parser';
import { parseSmsMessage } from '../../src/parsers/sms/sms.parser';
import { makeParsedEmail } from '../helpers/fixtures';

describe('source facts', () => {
  test('copies explicitly named parties in bank and UPI alerts', () => {
    expect(extractCounterparty('Info: UPI/123456/Received from RAHUL SHARMA/rahul@okhdfc', 'income')).toBe('RAHUL SHARMA');
    expect(extractCounterparty('Info: UPI/123456/Payment to ZOMATO/zomato@okicici', 'expense')).toBe('ZOMATO');
    expect(extractCounterparty('Sender: ABC TECHNOLOGIES PVT LTD\nUTR: ABC123456', 'income')).toBe('ABC TECHNOLOGIES PVT LTD');
    expect(extractCounterparty('Card spent at AMAZON INDIA on 26-Dec-26', 'expense')).toBe('AMAZON INDIA');
    expect(extractCounterparty('Transferred to: PRIYA KRISHNAN\nIFSC: SBIN0001234', 'expense')).toBe('PRIYA KRISHNAN');
  });

  test('does not turn a purpose, bank, account or balance into a party', () => {
    expect(extractCounterparty('Rs.500 debited from A/C XX1234 for lunch', 'expense')).toBeNull();
    expect(extractCounterparty('Your HDFC Bank account credited with INR 500 by salary credit', 'income')).toBeNull();
    expect(extractCounterparty('Payment to your account', 'expense')).toBeNull();
    expect(extractCounterparty('ATM withdrawal at HDFC ATM', 'transfer')).toBeNull();
    expect(factualDescription('income', null, 'bank')).toBe('Bank credit');
  });

  test('ignores balances and rejects ambiguous amounts', () => {
    expect(extractTransactionAmount('Avl Bal: Rs.12,400.50. Rs.500 debited from A/C')?.amountPaise).toBe(50000);
    expect(extractTransactionAmount('Rs.500 debited. Fee Rs.20')).toBeNull();
    expect(extractTransactionAmount('Offer on purchases above Rs.500')).toBeNull();
    expect(extractTransactionAmount('Rs.500 debited. Amount Rs.500')?.amountPaise).toBe(50000);
    expect(hasDirectionEvidence('Rs.500 credited', 'expense')).toBe(false);
    expect(extractExplicitReference('A/C XX1234. Ref 436123456789')).toBe('436123456789');
  });

  test('replaces unsupported model details with the original alert facts', () => {
    const email = makeParsedEmail({ subject: 'UPI Payment Alert - Rs.500 debited',
      senderEmail: 'alerts@hdfcbank.com', senderDomain: 'hdfcbank.com',
      combinedBody: 'Rs.500 debited from your A/C XX1234 via UPI to ZOMATO on 26-Dec-26. Ref 436123456789.' });
    const parsed = parseEmail(email).transaction!;
    const [grounded] = groundEmailTransactions([{ ...parsed, amount: 99999, merchant: 'Invented' }], [email]);
    expect(grounded.amount).toBe(50000);
    expect(grounded.merchant).toBe('ZOMATO');
    expect(grounded.metadata.sourceFactsVersion).toBe(1);
    expect(groundEmailTransactions([parsed], [])).toEqual([]);
  });

  test('SMS retains sender for a credit and leaves missing names empty', () => {
    const message = { sender: 'VM-HDFCBK', timestamp: '2026-12-26T10:00:00Z' };
    const credit = parseSmsMessage({ ...message, body: 'Rs.500 credited to A/C XX1234 via UPI. Received from RAHUL SHARMA on 26-Dec-26.' });
    const debit = parseSmsMessage({ ...message, body: 'Rs.500 debited from A/C XX1234 on 26-Dec-26.' });
    expect(credit.transaction?.merchant).toBe('RAHUL SHARMA');
    expect(debit.transaction?.merchant).toBeNull();
    expect(debit.transaction?.description).toBe('Bank debit');
  });
});
