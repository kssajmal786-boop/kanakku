/**
 * Synthetic Integration Tests: Cross-Source Gmail+SMS Deduplication & /sms API
 * Covers:
 *   • Gmail + SMS duplicate merged into ONE record with sources: ['gmail', 'sms']
 *   • Two legitimate identical-amount transactions preserved separately
 *   • Multiple bank accounts distinguished
 *   • Idempotent repeated SMS uploads
 *   • Multi-user isolation
 *   • Disabling tracking stops uploads immediately
 *   • Revoking device invalidates token immediately
 *   • Ephemeral relay ACK deletes payload from server DB
 */

import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../../src/app';
import { db } from '../../src/db';
import { config } from '../../src/config';
import { deduplicateAndMergeBatch } from '../../src/services/deduplication.service';
import { makeTransaction } from '../helpers/fixtures';

const app = createApp();

function makeJwt(userId: string, email: string): string {
  return jwt.sign(
    {
      userId,
      email,
      name: email.split('@')[0],
      encryptedAccessToken: 'test',
    },
    config.jwt.secret,
    { expiresIn: '1h' }
  );
}

describe('Cross-Source Gmail + SMS Deduplication', () => {
  test('merges matching Gmail + SMS transaction into ONE record preserving both sources', () => {
    const gmailTxn = makeTransaction({
      id: '11111111-1111-4111-8111-111111111111',
      amount: 50000, // ₹500
      date: '2026-12-26T10:00:00.000Z',
      type: 'expense',
      paymentMethod: 'upi',
      source: 'gmail',
      sources: ['gmail'],
      merchant: 'PhonePe',
      description: '₹500 paid through PhonePe',
      reference: 'UTR436123456789',
      metadata: { gmailMessageId: 'gmail_msg_500' },
    });

    const smsTxn = makeTransaction({
      id: '22222222-2222-4222-8222-222222222222',
      amount: 50000, // ₹500
      date: '2026-12-26T10:01:00.000Z',
      type: 'expense',
      paymentMethod: 'upi',
      source: 'sms',
      sources: ['sms'],
      merchant: null,
      accountReference: 'XXXX1234',
      description: 'Your account has been debited by ₹500 through UPI',
      reference: 'UTR436123456789',
      metadata: { smsHash: 'a'.repeat(64), smsSenderHeader: 'VM-HDFCBK', availableBalance: 950000 },
    });

    const res = deduplicateAndMergeBatch([smsTxn], [gmailTxn]);

    expect(res.unique.length).toBe(0);
    expect(res.duplicatesSkipped).toBe(1);
    expect(res.merged.length).toBe(1);

    const merged = res.merged[0];
    expect(merged.sources).toEqual(expect.arrayContaining(['gmail', 'sms']));
    expect(merged.accountReference).toBe('XXXX1234');
    expect(merged.metadata.gmailMessageId).toBe('gmail_msg_500');
    expect(merged.metadata.smsHash).toBe('a'.repeat(64));
    expect(merged.metadata.availableBalance).toBe(950000);
  });

  test('preserves two legitimate ₹500 UPI transactions with different merchants', () => {
    const existing = makeTransaction({
      id: '33333333-3333-4333-8333-333333333333',
      amount: 50000,
      date: '2026-12-26T12:00:00.000Z',
      paymentMethod: 'upi',
      merchant: 'Swiggy',
      reference: null,
      source: 'gmail',
      metadata: { gmailMessageId: 'msg_swiggy' },
    });

    const incoming = makeTransaction({
      id: '44444444-4444-4444-8444-444444444444',
      amount: 50000,
      date: '2026-12-26T12:02:00.000Z',
      paymentMethod: 'upi',
      merchant: 'Zomato',
      reference: null,
      source: 'sms',
      metadata: { smsHash: 'b'.repeat(64) },
    });

    const res = deduplicateAndMergeBatch([incoming], [existing]);
    expect(res.unique.length).toBe(1);
    expect(res.merged.length).toBe(0);
    expect(res.duplicatesSkipped).toBe(0);
  });

  test('preserves two legitimate identical-amount transactions hours apart with no ref/merchant', () => {
    const existing = makeTransaction({
      id: '55555555-5555-4555-8555-555555555555',
      amount: 50000,
      date: '2026-12-26T09:00:00.000Z',
      paymentMethod: 'upi',
      merchant: null,
      reference: null,
      source: 'gmail',
      metadata: { gmailMessageId: 'msg_morning' },
    });

    const incoming = makeTransaction({
      id: '66666666-6666-4666-8666-666666666666',
      amount: 50000,
      date: '2026-12-26T19:00:00.000Z',
      paymentMethod: 'upi',
      merchant: null,
      reference: null,
      source: 'sms',
      metadata: { smsHash: 'c'.repeat(64) },
    });

    const res = deduplicateAndMergeBatch([incoming], [existing]);
    expect(res.unique.length).toBe(1);
    expect(res.merged.length).toBe(0);
  });

  test('distinguishes identical-amount transactions from different bank accounts', () => {
    const acct1 = makeTransaction({
      id: '77777777-7777-4777-8777-777777777777',
      amount: 50000,
      date: '2026-12-26T10:00:00.000Z',
      paymentMethod: 'upi',
      merchant: null,
      reference: null,
      accountReference: 'XXXX1234',
      source: 'sms',
      metadata: { smsHash: 'd'.repeat(64) },
    });
    const acct2 = makeTransaction({
      id: '88888888-8888-4888-8888-888888888888',
      amount: 50000,
      date: '2026-12-26T10:01:00.000Z',
      paymentMethod: 'upi',
      merchant: null,
      reference: null,
      accountReference: 'XXXX5678',
      source: 'sms',
      metadata: { smsHash: 'e'.repeat(64) },
    });

    const res = deduplicateAndMergeBatch([acct2], [acct1]);
    expect(res.unique.length).toBe(1);
    expect(res.merged.length).toBe(0);
  });
});

describe('/sms API End-to-End Flow & Security Isolation', () => {
  const userA = 'usr_sms_test_a';
  const userB = 'usr_sms_test_b';
  const tokenA = makeJwt(userA, 'alice@example.com');
  const tokenB = makeJwt(userB, 'bob@example.com');

  beforeEach(async () => {
    await db.resetDatabase();
    await db.createUser({
      id: userA,
      email: 'alice@example.com',
      display_name: 'Alice',
      google_id: null,
      password_hash: null,
      language: 'en',
      account_status: 'active',
      last_login_at: null,
    });
    await db.createUser({
      id: userB,
      email: 'bob@example.com',
      display_name: 'Bob',
      google_id: null,
      password_hash: null,
      language: 'en',
      account_status: 'active',
      last_login_at: null,
    });
  });

  test('full lifecycle: register device, enable, upload, idempotent re-upload, user isolation, ACK, disable, revoke', async () => {
    // 1. Register Android device for User A
    const regRes = await request(app)
      .post('/sms/devices/register')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ deviceName: 'Alice Pixel', platform: 'android', smsPermissionStatus: 'granted' });

    expect(regRes.status).toBe(201);
    const deviceId = regRes.body.data.device.id;
    const deviceToken = regRes.body.data.deviceToken;
    expect(deviceToken).toMatch(/^smsdev_/);

    // 2. Upload blocked while tracking is disabled
    const disabledUpload = await request(app)
      .post('/sms/upload')
      .set('X-Device-Token', deviceToken)
      .send({
        messages: [
          {
            sender: 'VM-HDFCBK',
            body: 'Rs.500.00 debited from A/C XX1234 via UPI to ZOMATO on 26-Dec-26. Ref 436123456789.',
            timestamp: '2026-12-26T10:00:00.000Z',
          },
        ],
      });
    expect(disabledUpload.status).toBe(403);
    expect(disabledUpload.body.code).toBe('SMS_TRACKING_DISABLED');

    // 3. Enable SMS tracking for User A
    const enableRes = await request(app)
      .post('/sms/settings')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ trackingEnabled: true, permissionStatus: 'granted' });
    expect(enableRes.status).toBe(200);
    expect(enableRes.body.data.trackingEnabled).toBe(true);

    // 4. Upload synthetic batch (1 valid debit + 1 OTP)
    const sampleBatch = [
      {
        sender: 'VM-HDFCBK',
        body: 'Rs.500.00 debited from A/C XX1234 via UPI to ZOMATO on 26-Dec-26. Ref 436123456789.',
        timestamp: '2026-12-26T10:00:00.000Z',
      },
      {
        sender: 'VM-HDFCBK',
        body: 'Your OTP is 987654 for debit of Rs.500. Do not share.',
        timestamp: '2026-12-26T10:00:05.000Z',
      },
    ];
    const up1 = await request(app)
      .post('/sms/upload')
      .set('X-Device-Token', deviceToken)
      .send({ messages: sampleBatch });
    expect(up1.status).toBe(200);
    expect(up1.body.data.detected).toBe(1);
    expect(up1.body.data.ignored).toBe(1);

    // 5. Re-uploading identical SMS batch creates NO duplicates
    const up2 = await request(app)
      .post('/sms/upload')
      .set('X-Device-Token', deviceToken)
      .send({ messages: sampleBatch });
    expect(up2.status).toBe(200);
    expect(up2.body.data.detected).toBe(0);
    expect(up2.body.data.alreadyProcessed).toBe(2);

    // 6. User B CANNOT see User A's pending transactions or devices
    const bobPending = await request(app)
      .get('/sms/pending')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(bobPending.status).toBe(200);
    expect(bobPending.body.data.transactions.length).toBe(0);

    const bobRevokeAttempt = await request(app)
      .delete(`/sms/devices/${deviceId}`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(bobRevokeAttempt.status).toBe(404);

    // 7. User A pulls pending transaction & ACKs (payload deleted from relay)
    const alicePending = await request(app)
      .get('/sms/pending')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(alicePending.status).toBe(200);
    expect(alicePending.body.data.transactions.length).toBe(1);
    const txnId = alicePending.body.data.transactions[0].id;

    const ackRes = await request(app)
      .post('/sms/ack')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ transactionIds: [txnId], duplicatesPrevented: 1 });
    expect(ackRes.status).toBe(200);
    expect(ackRes.body.data.deleted).toBe(1);

    const afterAck = await request(app)
      .get('/sms/pending')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(afterAck.body.data.transactions.length).toBe(0);

    // 8. Disabling tracking stops further collection immediately
    await request(app)
      .post('/sms/settings')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ trackingEnabled: false });

    const stoppedUpload = await request(app)
      .post('/sms/upload')
      .set('X-Device-Token', deviceToken)
      .send({
        messages: [
          {
            sender: 'VM-HDFCBK',
            body: 'Rs.250.00 debited from A/C XX1234 via UPI to UBER on 26-Dec-26. Ref 777666555444.',
            timestamp: '2026-12-26T18:00:00.000Z',
          },
        ],
      });
    expect(stoppedUpload.status).toBe(403);

    // 9. Revoking device immediately invalidates token
    const revokeRes = await request(app)
      .delete(`/sms/devices/${deviceId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(revokeRes.status).toBe(200);

    const afterRevoke = await request(app)
      .post('/sms/upload')
      .set('X-Device-Token', deviceToken)
      .send({ messages: [] });
    expect(afterRevoke.status).toBe(401);
  });

  test('POST /sms/parse-preview parses pasted SMS alerts in memory and ignores OTPs', async () => {
    const res = await request(app)
      .post('/sms/parse-preview')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        messages: [
          {
            sender: 'VM-HDFCBK',
            body: 'Rs.750.00 debited from A/C XX1234 via UPI to SWIGGY on 26-Dec-26. Ref 555666777888.',
            timestamp: '2026-12-26T12:00:00.000Z',
          },
          {
            sender: 'VM-HDFCBK',
            body: 'Your OTP is 112233 for Rs.750. Do not share.',
            timestamp: '2026-12-26T12:00:05.000Z',
          },
        ],
      });

    expect(res.status).toBe(200);
    expect(res.body.data.transactions.length).toBe(1);
    expect(res.body.data.transactions[0].amount).toBe(75000);
    expect(res.body.data.ignoredCount).toBe(1);
  });
});
