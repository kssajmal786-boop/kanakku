import { classifyCategory, isSubscriptionCharge } from '../../src/parsers/category.classifier';
import { parseEmail } from '../../src/parsers/email.parser';
import { parseSmsMessage } from '../../src/parsers/sms/sms.parser';
import { makeParsedEmail, SAMPLE_EMAILS } from '../helpers/fixtures';

describe('subscription categories', () => {
  const classify = (merchant: string, body: string, type = 'expense') => classifyCategory({
    emailClass: 'card_debit', merchant, description: 'Card payment to ' + merchant, body, type
  });

  test('recognizes subscription services and explicit recurring charges before broad categories', () => {
    expect(classify('NETFLIX', 'Card spent INR 649 at NETFLIX')).toBe('subscription');
    expect(classify('Spotify', 'Card spent INR 119 at Spotify')).toBe('subscription');
    expect(classify('Acme Fitness', 'Monthly membership payment of INR 999')).toBe('subscription');
    expect(classify('Google One', 'Card spent INR 130')).toBe('subscription');
  });

  test('does not treat ordinary purchases, refunds or credits as subscription charges', () => {
    expect(classify('Amazon', 'Amazon order payment INR 999')).toBe('shopping');
    expect(isSubscriptionCharge('Netflix refund INR 649')).toBe(false);
    expect(isSubscriptionCharge('Spotify gift card purchase')).toBe(false);
    expect(classify('Netflix', 'Credit received', 'income')).not.toBe('subscription');
  });

  test('parses synthetic Gmail and SMS debits as subscription expenses', () => {
    const body = SAMPLE_EMAILS.cardTransaction.replace('AMAZON INDIA', 'NETFLIX');
    const email = parseEmail(makeParsedEmail({
      subject: 'HDFC Debit Card Transaction Alert', combinedBody: body
    }));
    const sms = parseSmsMessage({
      sender: 'VM-HDFCBK',
      body: 'Rs.649.00 debited from A/C XX1234 via UPI to NETFLIX on 26-Dec-26. Ref 436123456789.',
      timestamp: '2026-12-26T10:00:00.000Z'
    });
    expect(email.transaction).toMatchObject({ type: 'expense', category: 'subscription', source: 'gmail' });
    expect(sms.transaction).toMatchObject({ type: 'expense', category: 'subscription', source: 'sms' });
  });
});
