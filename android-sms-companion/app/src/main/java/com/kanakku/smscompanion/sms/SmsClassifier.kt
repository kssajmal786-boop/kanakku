package com.kanakku.smscompanion.sms

/**
 * Strict ON-DEVICE financial SMS pre-filter.
 * Runs BEFORE anything ever leaves the user's phone so OTPs, promotional
 * offers, and personal conversations are NEVER uploaded to the backend or AI.
 */
object SmsClassifier {

    private val otpPatterns = listOf(
        Regex("\\botp\\b", RegexOption.IGNORE_CASE),
        Regex("\\bone[\\s-]?time[\\s-]?(?:password|pin|code)\\b", RegexOption.IGNORE_CASE),
        Regex("\\bverification\\s+code\\b", RegexOption.IGNORE_CASE),
        Regex("\\bsecurity\\s+code\\b", RegexOption.IGNORE_CASE),
        Regex("\\bdo\\s+not\\s+share\\b", RegexOption.IGNORE_CASE),
        Regex("\\bcvv\\b|\\bmpin\\b|\\bpasscode\\b|\\b2fa\\b", RegexOption.IGNORE_CASE),
        Regex("\\blogin\\s+(?:alert|attempt|otp)\\b", RegexOption.IGNORE_CASE)
    )

    private val promoPatterns = listOf(
        Regex("\\bpre[\\s-]?approved\\b", RegexOption.IGNORE_CASE),
        Regex("\\bapply\\s+now\\b|\\bbuy\\s+now\\b|\\bshop\\s+now\\b", RegexOption.IGNORE_CASE),
        Regex("\\bdiscount\\b|\\bcoupon\\b|\\bpromo\\s*code\\b|\\bt&c\\s*apply\\b", RegexOption.IGNORE_CASE),
        Regex("\\binstant\\s+(?:personal\\s+)?loan\\b", RegexOption.IGNORE_CASE),
        Regex("\\bcredit\\s+limit\\s+increase\\b", RegexOption.IGNORE_CASE),
        Regex("\\bget\\s+(?:rs\\.?|₹|inr|\\d+%)\\s*cashback\\b", RegexOption.IGNORE_CASE),
        Regex("\\bwin\\s+(?:rs\\.?|₹|inr|upto)\\b", RegexOption.IGNORE_CASE),
        Regex("\\bflat\\s+(?:\\d+%|rs\\.?|₹|inr)\\b", RegexOption.IGNORE_CASE),
        Regex("\\bup\\s*to\\s+(?:\\d+%|rs\\.?|₹|inr)\\b", RegexOption.IGNORE_CASE),
        Regex("\\bunsubscribe\\b", RegexOption.IGNORE_CASE)
    )

    private val failedPatterns = listOf(
        Regex("\\b(?:transaction|txn|payment)\\s+(?:failed|declined|unsuccessful|rejected)\\b", RegexOption.IGNORE_CASE),
        Regex("\\binsufficient\\s+(?:funds|balance)\\b", RegexOption.IGNORE_CASE),
        Regex("\\bincorrect\\s+(?:pin|mpin|upi\\s*pin)\\b", RegexOption.IGNORE_CASE)
    )

    private val amountPattern = Regex(
        "(?:₹|rs\\.?|inr\\.?)\\s*[\\d,]+(?:\\.\\d{1,2})?|[\\d,]+(?:\\.\\d{1,2})?\\s*(?:₹|rs\\.?|inr)",
        RegexOption.IGNORE_CASE
    )

    private val txnVerbPattern = Regex(
        "\\b(?:debited|credited|spent|paid|withdrawn|refund(?:ed)?|revers(?:ed|al)|deposited|deducted|charged|purchase|used\\s+for)\\b",
        RegexOption.IGNORE_CASE
    )

    private val strongCompletedTxnPattern = Regex(
        "\\b(?:has\\s+been|is|was)\\s+(?:debited|credited|refunded|reversed|withdrawn)\\b",
        RegexOption.IGNORE_CASE
    )

    private val personalNumberRegex = Regex("^\\+?\\d{10,15}$")
    private val dltHeaderRegex = Regex("^[A-Za-z]{2}-[A-Za-z0-9]{4,8}(?:-[A-Za-z])?$")
    private val alphaBrandRegex = Regex("^[A-Za-z][A-Za-z0-9]{3,11}$")

    fun isCommercialSender(sender: String): Boolean {
        val cleaned = sender.trim()
        if (cleaned.isEmpty()) return false
        if (personalNumberRegex.matches(cleaned.replace(Regex("[\\s-]"), ""))) return false
        return dltHeaderRegex.matches(cleaned) || alphaBrandRegex.matches(cleaned)
    }

    /**
     * Returns true ONLY for eligible financial transaction alerts that are
     * safe to send to the user's authenticated Smart Finance backend.
     */
    fun isEligibleFinancialSms(sender: String, body: String): Boolean {
        val text = body.trim()
        if (text.length < 10) return false

        // Never upload OTPs or security alerts
        if (otpPatterns.any { it.containsMatchIn(text) }) return false

        // Never upload promotional / marketing offers
        if (promoPatterns.any { it.containsMatchIn(text) } && !strongCompletedTxnPattern.containsMatchIn(text)) {
            return false
        }

        // Must contain an amount and a financial transaction verb
        if (!amountPattern.containsMatchIn(text)) return false
        if (!txnVerbPattern.containsMatchIn(text)) return false

        // Reject personal phone numbers unless unmistakably a completed bank alert
        if (!isCommercialSender(sender) && !strongCompletedTxnPattern.containsMatchIn(text)) {
            return false
        }

        // Skip failed attempts unless a reversal/refund credit is stated
        if (failedPatterns.any { it.containsMatchIn(text) } &&
            !Regex("\\b(?:reversed|refunded)\\b", RegexOption.IGNORE_CASE).containsMatchIn(text)
        ) {
            return false
        }

        return true
    }
}
