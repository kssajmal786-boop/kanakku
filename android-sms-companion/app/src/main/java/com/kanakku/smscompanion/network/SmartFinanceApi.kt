package com.kanakku.smscompanion.network

import com.kanakku.smscompanion.sms.EligibleSms
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

data class UploadResult(
    val ok: Boolean,
    val scanned: Int = 0,
    val detected: Int = 0,
    val needsReview: Int = 0,
    val alreadyProcessed: Int = 0,
    val error: String? = null
)

/**
 * Authenticated HTTPS client for Smart Finance backend (/sms/*).
 * Uses ONLY the user's scoped, revocable device token (never API secrets).
 * Enforces HTTPS; cleartext HTTP is disabled in AndroidManifest.xml.
 */
class SmartFinanceApi(
    private val baseUrl: String,
    private val deviceToken: String
) {
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()

    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    fun updateSettings(trackingEnabled: Boolean, permissionStatus: String): Boolean {
        if (!baseUrl.startsWith("https://")) return false
        val body = JSONObject()
            .put("trackingEnabled", trackingEnabled)
            .put("permissionStatus", permissionStatus)
            .toString()
            .toRequestBody(jsonMedia)

        val request = Request.Builder()
            .url("$baseUrl/sms/settings")
            .addHeader("X-Device-Token", deviceToken)
            .post(body)
            .build()

        return client.newCall(request).execute().use { it.isSuccessful }
    }

    fun uploadEligibleSms(messages: List<EligibleSms>): UploadResult {
        if (!baseUrl.startsWith("https://")) {
            return UploadResult(ok = false, error = "HTTPS server URL is required")
        }
        val arr = JSONArray()
        for (m in messages) {
            arr.put(
                JSONObject()
                    .put("sender", m.sender)
                    .put("body", m.body)
                    .put("timestamp", m.isoTimestamp())
                    .put("clientHash", m.clientHash)
            )
        }
        val payload = JSONObject()
            .put("messages", arr)
            .put("useGeminiFallback", false)
            .toString()
            .toRequestBody(jsonMedia)

        val request = Request.Builder()
            .url("$baseUrl/sms/upload")
            .addHeader("X-Device-Token", deviceToken)
            .post(payload)
            .build()

        client.newCall(request).execute().use { resp ->
            val raw = resp.body?.string() ?: "{}"
            val json = runCatching { JSONObject(raw) }.getOrNull()
            if (!resp.isSuccessful || json?.optBoolean("success") != true) {
                return UploadResult(
                    ok = false,
                    error = json?.optString("error") ?: "HTTP ${resp.code}"
                )
            }
            val data = json.optJSONObject("data") ?: JSONObject()
            return UploadResult(
                ok = true,
                scanned = data.optInt("scanned"),
                detected = data.optInt("detected"),
                needsReview = data.optInt("needsReview"),
                alreadyProcessed = data.optInt("alreadyProcessed")
            )
        }
    }
}
