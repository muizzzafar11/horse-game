// Authoritative currency ledger entry (stored in DB and used in tests).
export interface LedgerEntry {
  round: number;
  type: 'withdrawal' | 'payout' | 'auction_payment' | 'burn' | 'remainder' | 'mint' | 'objective_bonus';
  playerId: string | null;
  amount: number;
  note: string;
}
