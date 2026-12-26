package com.kanakku.smscompanion.sms

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import com.kanakku.smscompanion.data.SecurePrefs
import com.kanakku.smscompanion.network.SmartFinanceApi
import java.util.Locale
import java.util.concurrent.Executors

/**
 * Listens for newly arriving SMS alerts strictly when:
 *   1. User has paired their device and enabled SMS tracking
 *   2. READ_SMS permission is granted
 *   3. SmsClassifier confirms it is a financial transaction alert
 *
 * All OTPs, promotions, and personal conversations are dropped on-device.
 */
class SmsBroadcastReceiver : BroadcastReceiver() {

    private val executor = Executors.newSingleThreadExecutor()

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return

        val prefs = SecurePrefs(context)
        if (!prefs.isPaired() || !prefs.trackingEnabled || !SmsReader.hasReadSmsPermission(context)) {
            return
        }

        val messages = Telephony.Sms.Intents.getMessagesFromIntent(intent)
        if (messages.isEmpty()) return

        val sender = messages.firstOrNull()?.displayOriginatingAddress ?: ""
        val body = messages.joinToString("") { it.displayMessageBody ?: "" }
        val ts = messages.firstOrNull()?.timestampMillis ?: System.currentTimeMillis()

        if (!SmsClassifier.isEligibleFinancialSms(sender, body)) {
            return
        }

        val pendingResult = goAsync()
        executor.execute {
            try {
                val api = SmartFinanceApi(prefs.serverBaseUrl, prefs.deviceToken)
                val sms = EligibleSms(
                    sender = sender.trim().uppercase(Locale.US),
                    body = body.trim(),
                    timestampMs = ts,
                    clientHash = SmsReader.computeSha256Hash(sender, body, ts)
                )
                val res = api.uploadEligibleSms(listOf(sms))
                if (res.ok && ts > prefs.lastSyncedTimestampMs) {
                    prefs.lastSyncedTimestampMs = ts
                }
            } finally {
                pendingResult.finish()
            }
        }
    }
}
