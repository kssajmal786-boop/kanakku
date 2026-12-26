package com.kanakku.smscompanion

import com.kanakku.smscompanion.sms.SmsClassifier
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Synthetic unit tests verifying on-device SMS filtering rules.
 * Uses strictly synthetic test messages — never real private SMS data.
 */
class SmsClassifierTest {

    @Test
    fun acceptsUpiDebitAlert() {
        val sms = "Rs.500.00 debited from A/C XX1234 via UPI to ZOMATO on 26-Dec-26. Ref 436123456789. Avl Bal Rs.12,400.00"
        assertTrue(SmsClassifier.isEligibleFinancialSms("VM-HDFCBK", sms))
    }

    @Test
    fun acceptsCreditCardPurchase() {
        val sms = "Alert: Your HDFC Bank Credit Card XX9876 spent INR 1,299.00 at AMAZON INDIA on 26/12/2026."
        assertTrue(SmsClassifier.isEligibleFinancialSms("AD-HDFCCC", sms))
    }

    @Test
    fun acceptsRefundAlert() {
        val sms = "Refund of Rs.799.00 credited to your ICICI Bank A/C XX5678 from FLIPKART on 26-Dec-26."
        assertTrue(SmsClassifier.isEligibleFinancialSms("VK-ICICIB", sms))
    }

    @Test
    fun ignoresOtpMessage() {
        val sms = "Your OTP for Rs.500.00 debit on HDFC card XX1234 is 482910. Do not share this code with anyone."
        assertFalse(SmsClassifier.isEligibleFinancialSms("VM-HDFCBK", sms))
    }

    @Test
    fun ignoresPromotionalMessageWithAmount() {
        val sms = "Congratulations! Pre-approved instant personal loan of Rs.5,00,000 available. Apply now! T&C apply."
        assertFalse(SmsClassifier.isEligibleFinancialSms("AX-LOANIN", sms))
    }

    @Test
    fun ignoresPersonalChat() {
        val sms = "Hey I paid Rs.500 for lunch today, send me later!"
        assertFalse(SmsClassifier.isEligibleFinancialSms("+919876543210", sms))
    }

    @Test
    fun ignoresFailedTransaction() {
        val sms = "Transaction failed: UPI payment of Rs.1,200.00 from A/C XX1234 could not be processed due to insufficient balance."
        assertFalse(SmsClassifier.isEligibleFinancialSms("VM-SBIUPI", sms))
    }
}
