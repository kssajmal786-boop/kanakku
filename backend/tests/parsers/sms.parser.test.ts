/**
 * Synthetic Tests: Modular Financial SMS Filter & Parser
 * Strictly synthetic messages — no real private SMS data.
 */

import { filterFinancialSms } from '../../src/parsers/sms/sms.filter';
import { parseSmsMessage, parseSmsBatch } from '../../src/parsers/sms/sms.parser';
import { normalizeAndValidate } from '../../src/services/normalizer.service';

describe('SMS Filter (OTP, Promo, Personal, Failed)', () => {
  test('ignores OTP message even from known bank sender', () => {
    const res = filterFinancialSms(
      'VM-HDFCBK',
      'Your OTP for Rs.500.00 debit on HDFC card XX1234 is 482910. Do not share with anyone.'
    );
    expect(res.eligible).toBe(false);
    expect(res.classification).toBe('ignored');
    expect(res.reason).toBe('otp_or_security_message');
  });

  test('ignores promotional / pre-approved loan message with INR amount', () => {
    const res = filterFinancialSms(
      'AX-AXISBK',
      'Congratulations! You have a pre-approved instant personal loan of Rs.5,00,000. Apply now! T&C apply.'
    );
    expect(res.eligible).toBe(false);
    expect(res.classification).toBe('ignored');
    expect(res.reason).toBe('promotional_or_marketing');
  });

  test('ignores cashback offer marketing message', () => {
    const res = filterFinancialSms(
      'AD-PAYTM',
      'Special offer! Get Rs.500 cashback on shopping above Rs.1,999. Use code SAVE500.'
    );
    expect(res.eligible).toBe(false);
    expect(res.classification).toBe('ignored');
  });

  test('ignores personal conversation containing amount', () => {
    const res = filterFinancialSms(
      '+919876543210',
      'Hey bro I paid Rs.500 for lunch today, gpay me later!'
    );
    expect(res.eligible).toBe(false);
    expect(res.classification).toBe('ignored');
  });

  test('separates failed/declined transaction attempt', () => {
    const res = filterFinancialSms(
      'VM-SBIUPI',
      'Transaction failed: UPI payment of Rs.1,200.00 from A/C XX1234 could not be completed due to insufficient balance.'
    );
    expect(res.eligible).toBe(false);
    expect(res.classification).toBe('failed_transaction');
  });
});

describe('SMS Parser (Debit, Credit, UPI, Card, Refund, Reversal, Formats)', () => {
  test('parses UPI debit alert with INR formatting, account ref, ref ID, and balance', () => {
    const result = parseSmsMessage({
      sender: 'VM-HDFCBK',
      body: 'Rs.500.00 debited from A/C XX1234 via UPI to ZOMATO on 26-Dec-26. Ref 436123456789. Avl Bal Rs.12,400.50',
      timestamp: '2026-12-26T10:00:00.000Z',
    });

    expect(result.success).toBe(true);
    expect(result.transaction).not.toBeNull();
    const txn = result.transaction!;
    expect(txn.amount).toBe(50000);
    expect(txn.type).toBe('expense');
    expect(txn.paymentMethod).toBe('upi');
    expect(txn.source).toBe('sms');
    expect(txn.sources).toEqual(['sms']);
    expect(txn.accountReference).toBe('XXXX1234');
    expect(txn.reference).toBe('436123456789');
    expect(txn.metadata.bankName).toBe('HDFC Bank');
    expect(txn.metadata.availableBalance).toBe(1240050);
    expect(txn.confidence).toBeGreaterThanOrEqual(0.8);
    expect(txn.metadata).not.toHaveProperty('body');
    expect(txn.metadata).not.toHaveProperty('smsBody');

    const validation = normalizeAndValidate(txn);
    expect(validation.valid).toBe(true);
  });

  test('parses Indian lakh-formatted salary credit', () => {
    const result = parseSmsMessage({
      sender: 'VK-ICICIB',
      body: 'Dear Customer, Your A/c XX5678 is credited with INR 1,25,000.00 on 26/12/2026 by SALARY CREDIT. Ref UTR202612260001. Avl Bal INR 1,50,000.00',
      timestamp: '2026-12-26T08:00:00.000Z',
    });

    expect(result.success).toBe(true);
    const txn = result.transaction!;
    expect(txn.amount).toBe(12500000);
    expect(txn.type).toBe('income');
    expect(txn.accountReference).toBe('XXXX5678');
    expect(txn.metadata.bankName).toBe('ICICI Bank');
    expect(txn.category).toBe('salary');
  });

  test('parses credit card purchase', () => {
    const result = parseSmsMessage({
      sender: 'AD-HDFCCC',
      body: 'Alert: INR 1,299.00 spent on HDFC Bank Credit Card XX9876 at AMAZON INDIA on 2026-12-26. Ref 998877665544.',
      timestamp: '2026-12-26T14:20:00.000Z',
    });

    expect(result.success).toBe(true);
    const txn = result.transaction!;
    expect(txn.amount).toBe(129900);
    expect(txn.type).toBe('expense');
    expect(txn.paymentMethod).toBe('card');
    expect(txn.accountReference).toBe('XXXX9876');
    expect(txn.metadata.cardLast4).toBe('9876');
    expect(txn.category).toBe('shopping');
  });

  test('detects refund and reversal alerts as income/refund', () => {
    const refund = parseSmsMessage({
      sender: 'VK-ICICIB',
      body: 'Refund of Rs.799.00 credited to your ICICI Bank A/C XX5678 from FLIPKART on 26-Dec-26. Ref RF123456789.',
      timestamp: '2026-12-26T15:00:00.000Z',
    });
    expect(refund.success).toBe(true);
    expect(refund.kind).toBe('refund');
    expect(refund.transaction?.type).toBe('income');
    expect(refund.transaction?.category).toBe('refund');

    const reversal = parseSmsMessage({
      sender: 'VM-SBIUPI',
      body: 'Failed UPI txn of Rs.450.00 has been reversed and credited to A/C XX1234 on 26-Dec-26. Ref REV998877.',
      timestamp: '2026-12-26T16:00:00.000Z',
    });
    expect(reversal.success).toBe(true);
    expect(reversal.kind).toBe('reversal');
    expect(reversal.transaction?.type).toBe('income');
    expect(reversal.transaction?.category).toBe('refund');
  });

  test('distinguishes ATM withdrawal as transfer (never expense)', () => {
    const result = parseSmsMessage({
      sender: 'AT-ATMSBI',
      body: 'Rs.5,000.00 withdrawn at ATM from A/C XX1234 on 26-Dec-26. Avl Bal Rs.10,000.00',
      timestamp: '2026-12-26T11:00:00.000Z',
    });
    expect(result.success).toBe(true);
    expect(result.transaction?.paymentMethod).toBe('atm');
    expect(result.transaction?.type).toBe('transfer');
    expect(result.transaction?.category).toBe('atm_withdrawal');
  });

  test('batch parser flags ignored & failed counts cleanly', async () => {
    const summary = await parseSmsBatch([
      {
        sender: 'VM-HDFCBK',
        body: 'Rs.300 debited from A/C XX1234 via UPI to SWIGGY on 26-Dec-26. Ref 112233445566.',
        timestamp: '2026-12-26T13:00:00.000Z',
      },
      {
        sender: 'VM-HDFCBK',
        body: 'Your OTP is 123456 for transaction of Rs.300. Do not share.',
        timestamp: '2026-12-26T13:00:01.000Z',
      },
      {
        sender: 'VM-SBIUPI',
        body: 'Transaction failed: UPI debit of Rs.900 from A/C XX1234 declined due to insufficient funds.',
        timestamp: '2026-12-26T13:05:00.000Z',
      },
    ]);

    expect(summary.parsed.length).toBe(1);
    expect(summary.ignoredCount).toBe(1);
    expect(summary.failedTxnCount).toBe(1);
    expect(summary.parseErrors.length).toBe(0);
  });
});
