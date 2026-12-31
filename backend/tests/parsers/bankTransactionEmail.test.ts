import { BANK_EMAIL_DOMAINS, emailAddressFromHeader, isBankEmailAddress, isBankTransactionEmail } from '../../src/parsers/bankTransactionEmail';
import { FINANCIAL_SEARCH_QUERY, parseGmailMessage } from '../../src/services/gmail.service';

const alert = (from: string, subject: string, combinedBody: string) =>
  isBankTransactionEmail({ from, subject, combinedBody });

describe('Bank-only Gmail imports', () => {
  test.each([
    'alerts@hdfcbank.com',
    'HDFC Bank <alerts@alerts.hdfcbank.com>',
    'SBI <notify@onlinesbi.com>',
  ])('recognizes bank address %s', (from) => expect(isBankEmailAddress(from)).toBe(true));

  test.each([
    'HDFC Bank <news@shopping.example>',
    'alerts@hdfcbank.com.example.org',
    'payments@google.com', 'alerts@phonepe.com', 'orders@amazonpay.in',
    'offers@visa.com', 'hdfcbank.com', '',
  ])('excludes non-bank address %s', (from) => expect(isBankEmailAddress(from)).toBe(false));

  test('uses the address in the From header', () => {
    expect(emailAddressFromHeader('HDFC Bank <ALERTS@HDFCBANK.COM>')).toBe('alerts@hdfcbank.com');
    const parsed = parseGmailMessage({
      id: '1', threadId: '1', payload: { mimeType: 'text/plain', headers: [
        { name: 'From', value: 'HDFC Bank <news@shopping.example>' },
        { name: 'Subject', value: 'Account debited' },
      ] },
    });
    expect(parsed.senderDomain).toBe('shopping.example');
    expect(isBankTransactionEmail(parsed)).toBe(false);
  });

  test.each([
    ['Account debited', 'Your account was debited by INR 1,250.00 via UPI.'],
    ['Salary credit', 'Your account has been credited with Rs. 45,000.00 as salary.'],
    ['Card transaction', 'Your card was charged ₹499 for a purchase.'],
    ['ATM withdrawal', 'INR 2,000 was withdrawn from your account at the ATM.'],
    ['Refund credited', 'Your account was credited with INR 120 for the refund.'],
    ['Account debited', 'Your account was debited INR 500, available balance INR 8,000.'],
  ])('accepts completed bank alert %s', (subject, body) => {
    expect(alert('Bank <alerts@hdfcbank.com>', subject, body)).toBe(true);
  });

  test.each([
    ['Special offer', 'Your account can be credited with INR 500. Apply now.'],
    ['Monthly statement', 'Your account was debited by INR 500.'],
    ['Payment reminder', 'Your card payment of INR 500 is due tomorrow.'],
    ['Transaction pending', 'Your account was debited by INR 500. Transaction pending.'],
    ['Payment failed', 'Your payment of INR 500 was not completed.'],
    ['Account alert', 'Your account was debited. Available balance INR 8,000.'],
    ['Account alert', 'Your account was not debited INR 500.'],
    ['Account alert', 'You have been credited with reward points. Your account balance is INR 500.'],
    ['Verification code', 'Your OTP is 123456 for a card payment of INR 500.'],
  ])('excludes non-transaction alert %s', (subject, body) => {
    expect(alert('alerts@hdfcbank.com', subject, body)).toBe(false);
  });

  test('limits Gmail discovery to bank domains', () => {
    for (const domain of BANK_EMAIL_DOMAINS) expect(FINANCIAL_SEARCH_QUERY).toContain(`from:${domain}`);
    expect(FINANCIAL_SEARCH_QUERY).not.toContain('from:google.com');
    expect(FINANCIAL_SEARCH_QUERY).not.toContain('from:phonepe.com');
  });
});

describe('Alerts that were previously missed', () => {
  test.each(['alerts@hdfcbank.net', 'alerts@hdfcbank.bank.in', 'customernotification@icici.bank.in'])(
    'recognizes %s', (from) => expect(isBankEmailAddress(from)).toBe(true));

  test('keeps an alert with OTP and promo wording in its footer', () => {
    expect(alert('alerts@hdfcbank.bank.in', 'UPI txn alert',
      'Rs. 250.00 has been debited from account XX1234. Never share your OTP. Apply now for a card.')).toBe(true);
  });

  test('applies exclusion words to the subject only', () => {
    expect(FINANCIAL_SEARCH_QUERY).toContain('-subject:"OTP"');
    expect(FINANCIAL_SEARCH_QUERY).not.toContain('-{');
  });
});
