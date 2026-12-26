# Smart Finance SMS Companion (Android / Kotlin)

Native Android companion app for **Smart Finance (Kanakku)** that reads bank, UPI, credit card, and wallet transaction SMS alerts **with explicit user consent**, filters out OTPs / promos / personal chats **on-device**, and sends only eligible alerts over **HTTPS** to the existing Smart Finance backend (`/sms/upload`).

## Privacy & Security Guarantees
- **Zero embedded secrets:** No Gemini keys, DB credentials, or JWT secrets are bundled in the APK.
- **Scoped device token:** Pair via **Settings → SMS Sync → Connect Android Device** in the Smart Finance PWA. Tokens are stored encrypted at rest (`EncryptedSharedPreferences` / Android Keystore) and can be revoked immediately.
- **Prominent disclosure first:** The OS `READ_SMS` / `RECEIVE_SMS` permission prompt is shown *only* after the user reads and agrees to the in-app disclosure and enables the toggle.
- **On-device filtering:** `SmsClassifier` drops OTPs, verification codes, promotional offers, failed attempts, and personal phone numbers *before* any network call.
- **HTTPS only:** `android:usesCleartextTraffic="false"` enforces encrypted transport.

## Build & Install (Requires Android Studio + Physical Android Device)
> **Note:** This repository environment has JDK 21 installed, but does **not** have Android Studio, Android SDK, Gradle, or `adb`. Compile and verify on a workstation with Android Studio:

1. Open `cashflow-app/android-sms-companion` in **Android Studio** (Koala / Ladybug or newer).
2. Let Android Studio install SDK Platform 35 and sync Gradle.
3. Run unit tests: `./gradlew test` (or run `SmsClassifierTest` in Android Studio).
4. Connect a physical Android device (USB debugging enabled) and run the `app` configuration.
5. In the Smart Finance PWA, open **Settings → SMS Sync → Connect Android Device**, copy the one-time `smsdev_...` token, and paste it along with your deployed **HTTPS** backend URL into the companion app.
6. Enable **SMS Transaction Tracking**, review the prominent disclosure, grant SMS permission, and tap **Sync Now**.
7. Back in the Smart Finance PWA, click **Sync Now** in **Settings → SMS Sync** to pull, deduplicate/merge with Gmail, and import transactions into IndexedDB.

## Google Play Policy Notice (`READ_SMS` / `RECEIVE_SMS`)
- Google Play restricts `READ_SMS` / `RECEIVE_SMS` to default SMS handlers unless an app qualifies under the **SMS-based financial transaction / money management exception**.
- Before publishing on Google Play, submit the **Permission Declaration Form** with a demo video showing the prominent disclosure and core financial tracking flow, confirm zero personal SMS exfiltration, and maintain a strict Privacy Policy.
- **Hackathon / direct sideload:** Direct APK installation supports full `READ_SMS` / `RECEIVE_SMS` with user consent.
- **Play Store alternative:** If Play Store review rejects `READ_SMS`, an optional `NotificationListenerService` adapter can feed payment app notifications into the exact same backend `/sms/upload` pipeline.
