package com.kanakku.smscompanion.sync

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.kanakku.smscompanion.data.SecurePrefs
import com.kanakku.smscompanion.network.SmartFinanceApi
import com.kanakku.smscompanion.sms.SmsReader
import java.util.concurrent.TimeUnit

/**
 * Periodic WorkManager job that scans new SMS alerts locally, uploads ONLY
 * eligible financial alerts over HTTPS, and halts immediately when tracking
 * is disabled or permission is revoked.
 */
class SmsSyncWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val prefs = SecurePrefs(applicationContext)
        if (!prefs.isPaired() || !prefs.trackingEnabled) {
            return Result.success()
        }
        if (!SmsReader.hasReadSmsPermission(applicationContext)) {
            return Result.success()
        }

        val since = prefs.lastSyncedTimestampMs.takeIf { it > 0L }
            ?: (System.currentTimeMillis() - 7L * 24 * 60 * 60 * 1000)

        val eligible = SmsReader.readEligibleTransactionsSince(applicationContext, since)
        if (eligible.isEmpty()) {
            return Result.success()
        }

        val api = SmartFinanceApi(prefs.serverBaseUrl, prefs.deviceToken)
        val result = api.uploadEligibleSms(eligible)
        return if (result.ok) {
            prefs.lastSyncedTimestampMs = eligible.maxOf { it.timestampMs }
            Result.success()
        } else {
            Result.retry()
        }
    }

    companion object {
        private const val WORK_NAME = "smart_finance_sms_periodic_sync"

        fun schedule(context: Context) {
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()

            val request = PeriodicWorkRequestBuilder<SmsSyncWorker>(15, TimeUnit.MINUTES)
                .setConstraints(constraints)
                .build()

            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                WORK_NAME,
                ExistingPeriodicWorkPolicy.UPDATE,
                request
            )
        }

        fun cancel(context: Context) {
            WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME)
        }
    }
}
