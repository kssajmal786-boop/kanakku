import type { TransactionType } from '../types/transaction.types';
export declare function hasDirectionEvidence(text: string, type: TransactionType): boolean;
export declare function extractTransactionAmount(text: string): {
    amountPaise: number;
    rawAmount: string;
} | null;
export declare function extractCounterparty(text: string, type: TransactionType): string | null;
export declare function extractExplicitReference(text: string): string | null;
export declare function factualDescription(type: TransactionType, party: string | null, method: string): string;
