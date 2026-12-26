package com.kanakku.smscompanion.sms

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.Telephony
import androidx.core.content.ContextCompat
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

data class EligibleSms(
    val sender: String,
    val body: String,
    val timestampMs: Long,
    val clientHash: String
) {
    fun isoTimestamp(): String {
        val fmt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
        fmt.timeZone = TimeZone.getTimeZone("UTC")
        return fmt.format(Date(timestampMs))
    }
}

/**
 * Reads SMS inbox ONLY when READ_SMS permission is granted AND the user
 * has explicitly enabled SMS tracking. Filters every message ON-DEVICE
 * via SmsClassifier and returns ONLY financial transaction alerts.
 */
object SmsReader {

    fun hasReadSmsPermission(context: Context): Boolean {
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.READ_SMS
        ) == PackageManager.PERMISSION_GRANTED
    }

    fun readEligibleTransactionsSince(
        context: Context,
        sinceTimestampMs: Long,
        maxMessages: Int = 150
    ): List<EligibleSms> {
        if (!hasReadSmsPermission(context)) return emptyList()

        val eligible = mutableListOf<EligibleSms>()
        val projection = arrayOf(
            Telephony.Sms.ADDRESS,
            Telephony.Sms.BODY,
            Telephony.Sms.DATE
        )
        val selection = "${Telephony.Sms.DATE} > ?"
        val selectionArgs = arrayOf(sinceTimestampMs.toString())
        val sortOrder = "${Telephony.Sms.DATE} ASC"

        context.contentResolver.query(
            Telephony.Sms.Inbox.CONTENT_URI,
            projection,
            selection,
            selectionArgs,
            sortOrder
        )?.use { cursor ->
            val addrIdx = cursor.getColumnIndexOrThrow(Telephony.Sms.ADDRESS)
            val bodyIdx = cursor.getColumnIndexOrThrow(Telephony.Sms.BODY)
            val dateIdx = cursor.getColumnIndexOrThrow(Telephony.Sms.DATE)

            while (cursor.moveToNext() && eligible.size < maxMessages) {
                val sender = cursor.getString(addrIdx) ?: ""
                val body = cursor.getString(bodyIdx) ?: ""
                val ts = cursor.getLong(dateIdx)

                // Strictly ignore OTPs, promos, personal chats, and failed attempts on-device
                if (SmsClassifier.isEligibleFinancialSms(sender, body)) {
                    eligible.add(
                        EligibleSms(
                            sender = sender.trim().uppercase(Locale.US),
                            body = body.trim(),
                            timestampMs = ts,
                            clientHash = computeSha256Hash(sender, body, ts)
                        )
                    )
                }
            }
        }

        return eligible
    }

    fun computeSha256Hash(sender: String, body: String, timestampMs: Long): String {
        val dayFmt = SimpleDateFormat("yyyy-MM-dd", Locale.US)
        dayFmt.timeZone = TimeZone.getTimeZone("UTC")
        val day = dayFmt.format(Date(timestampMs))
        val normBody = body.lowercase(Locale.US).replace(Regex("\\s+"), " ").trim()
        val input = "${sender.trim().uppercase(Locale.US)}|$day|$normBody"
        val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }
}
