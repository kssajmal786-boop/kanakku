package com.kanakku.smscompanion.ui

import android.Manifest
import android.content.pm.PackageManager
import android.os.Bundle
import android.widget.Button
import android.widget.EditText
import android.widget.Switch
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.kanakku.smscompanion.R
import com.kanakku.smscompanion.data.SecurePrefs
import com.kanakku.smscompanion.network.SmartFinanceApi
import com.kanakku.smscompanion.sms.SmsReader
import com.kanakku.smscompanion.sync.SmsSyncWorker
import java.util.concurrent.Executors

/**
 * Companion UI implementing:
 *   • Prominent in-app disclosure BEFORE requesting READ_SMS permission
 *   • User-controlled enable/disable toggle
 *   • Device pairing via scoped revocable device token
 *   • Manual Sync Now & Disconnect actions
 */
class MainActivity : AppCompatActivity() {

    private lateinit var prefs: SecurePrefs
    private val executor = Executors.newSingleThreadExecutor()

    private lateinit var serverUrlInput: EditText
    private lateinit var deviceTokenInput: EditText
    private lateinit var trackingSwitch: Switch
    private lateinit var statusText: TextView
    private lateinit var syncNowButton: Button
    private lateinit var disconnectButton: Button

    private val requestSmsPermissions = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        val granted = grants[Manifest.permission.READ_SMS] == true
        if (granted) {
            prefs.trackingEnabled = true
            trackingSwitch.isChecked = true
            SmsSyncWorker.schedule(this)
            syncPermissionStatusWithServer(trackingEnabled = true, permissionStatus = "granted")
            updateStatusUi("SMS permission granted. Tracking is active.")
        } else {
            prefs.trackingEnabled = false
            trackingSwitch.isChecked = false
            SmsSyncWorker.cancel(this)
            syncPermissionStatusWithServer(trackingEnabled = false, permissionStatus = "denied")
            updateStatusUi("SMS permission denied. No messages will be read or uploaded.")
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        prefs = SecurePrefs(this)
        serverUrlInput = findViewById(R.id.inputServerUrl)
        deviceTokenInput = findViewById(R.id.inputDeviceToken)
        trackingSwitch = findViewById(R.id.switchTracking)
        statusText = findViewById(R.id.textStatus)
        syncNowButton = findViewById(R.id.btnSyncNow)
        disconnectButton = findViewById(R.id.btnDisconnect)

        serverUrlInput.setText(prefs.serverBaseUrl)
        deviceTokenInput.setText(prefs.deviceToken)
        trackingSwitch.isChecked = prefs.trackingEnabled && SmsReader.hasReadSmsPermission(this)

        findViewById<Button>(R.id.btnSavePairing).setOnClickListener {
            val url = serverUrlInput.text.toString().trim().trimEnd('/')
            val token = deviceTokenInput.text.toString().trim()
            if (!url.startsWith("https://")) {
                updateStatusUi("Error: Server URL must start with https://")
                return@setOnClickListener
            }
            if (!token.startsWith("smsdev_")) {
                updateStatusUi("Error: Paste the scoped device token from Smart Finance Settings.")
                return@setOnClickListener
            }
            prefs.serverBaseUrl = url
            prefs.deviceToken = token
            updateStatusUi("Device paired successfully. Enable tracking below to grant SMS permission.")
        }

        trackingSwitch.setOnCheckedChangeListener { _, isChecked ->
            if (!isChecked) {
                prefs.trackingEnabled = false
                SmsSyncWorker.cancel(this)
                syncPermissionStatusWithServer(
                    trackingEnabled = false,
                    permissionStatus = if (SmsReader.hasReadSmsPermission(this)) "granted" else "denied"
                )
                updateStatusUi("SMS tracking disabled. Collection stopped.")
                return@setOnCheckedChangeListener
            }

            if (!prefs.isPaired()) {
                trackingSwitch.isChecked = false
                updateStatusUi("Pair this device first with your Smart Finance HTTPS URL and token.")
                return@setOnCheckedChangeListener
            }

            if (SmsReader.hasReadSmsPermission(this)) {
                prefs.trackingEnabled = true
                SmsSyncWorker.schedule(this)
                syncPermissionStatusWithServer(trackingEnabled = true, permissionStatus = "granted")
                updateStatusUi("SMS tracking enabled.")
            } else {
                // Reset switch until user accepts prominent disclosure & grants permission
                trackingSwitch.isChecked = false
                showProminentDisclosureDialog()
            }
        }

        syncNowButton.setOnClickListener { runManualSync() }
        disconnectButton.setOnClickListener {
            SmsSyncWorker.cancel(this)
            syncPermissionStatusWithServer(trackingEnabled = false, permissionStatus = "unknown")
            prefs.clearPairing()
            deviceTokenInput.setText("")
            trackingSwitch.isChecked = false
            updateStatusUi("Device disconnected. All tracking stopped.")
        }

        updateStatusUi(
            when {
                !prefs.isPaired() -> "Not paired yet."
                !SmsReader.hasReadSmsPermission(this) -> "Paired. SMS permission not granted."
                prefs.trackingEnabled -> "Active and monitoring financial SMS alerts."
                else -> "Paired. SMS tracking is paused."
            }
        )
    }

    private fun showProminentDisclosureDialog() {
        AlertDialog.Builder(this)
            .setTitle(R.string.disclosure_title)
            .setMessage(R.string.disclosure_message)
            .setCancelable(false)
            .setPositiveButton(R.string.disclosure_accept) { _, _ ->
                prefs.disclosureAccepted = true
                requestSmsPermissions.launch(
                    arrayOf(Manifest.permission.READ_SMS, Manifest.permission.RECEIVE_SMS)
                )
            }
            .setNegativeButton(R.string.disclosure_decline) { _, _ ->
                updateStatusUi("Permission not requested. SMS tracking remains off.")
            }
            .show()
    }

    private fun runManualSync() {
        if (!prefs.isPaired() || !prefs.trackingEnabled || !SmsReader.hasReadSmsPermission(this)) {
            updateStatusUi("Enable SMS tracking and grant permission before syncing.")
            return
        }
        updateStatusUi("Scanning SMS inbox on-device...")
        executor.execute {
            val since = prefs.lastSyncedTimestampMs.takeIf { it > 0L }
                ?: (System.currentTimeMillis() - 30L * 24 * 60 * 60 * 1000)
            val eligible = SmsReader.readEligibleTransactionsSince(this, since)
            if (eligible.isEmpty()) {
                runOnUiThread { updateStatusUi("No new financial SMS alerts found.") }
                return@execute
            }
            val api = SmartFinanceApi(prefs.serverBaseUrl, prefs.deviceToken)
            val res = api.uploadEligibleSms(eligible)
            runOnUiThread {
                if (res.ok) {
                    prefs.lastSyncedTimestampMs = eligible.maxOf { it.timestampMs }
                    updateStatusUi(
                        "Synced ${res.scanned} alert(s): ${res.detected} detected, ${res.needsReview} review, ${res.alreadyProcessed} duplicate(s) skipped."
                    )
                } else {
                    updateStatusUi("Sync failed: ${res.error}")
                }
            }
        }
    }

    private fun syncPermissionStatusWithServer(trackingEnabled: Boolean, permissionStatus: String) {
        if (!prefs.isPaired()) return
        executor.execute {
            runCatching {
                SmartFinanceApi(prefs.serverBaseUrl, prefs.deviceToken)
                    .updateSettings(trackingEnabled, permissionStatus)
            }
        }
    }

    private fun updateStatusUi(message: String) {
        val perm = if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED) {
            "Granted"
        } else {
            "Not granted"
        }
        statusText.text = "Status: $message\nREAD_SMS permission: $perm"
    }
}
