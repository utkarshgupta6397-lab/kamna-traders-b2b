/**
 * Shared Monthly Summary Net Movement Calculation & Formatting
 * Kamna Traders ERP | Customer Statement Views & PDF Exports
 *
 * Presentation-only helper: computes Monthly Total Debit - Monthly Total Credit
 * without altering underlying ledger balances or transaction running balances.
 */

export type MonthlyNetMovementTone = 'positive' | 'negative' | 'neutral';

export interface MonthlyNetMovementPresentation {
  netMovement: number;
  text: string;
  tone: MonthlyNetMovementTone;
}

/**
 * Computes Monthly Net Movement = Monthly Total Debit - Monthly Total Credit,
 * rounded to two decimal places and normalized to avoid -0 or sub-cent noise.
 */
export function calculateMonthlyNetMovement(
  debitTotal: number | null | undefined,
  creditTotal: number | null | undefined
): number {
  const debit = Number(debitTotal || 0);
  const credit = Number(creditTotal || 0);
  const raw = debit - credit;
  const rounded = Math.round(raw * 100) / 100;
  if (Math.abs(rounded) < 0.005 || Object.is(rounded, -0)) {
    return 0;
  }
  return rounded;
}

/**
 * Formats a monthly net movement value according to ERP presentation rules:
 * - Positive (Debit > Credit): "+₹X.XX" (rose/red, no arrow)
 * - Negative (Credit > Debit): "−₹X.XX" (emerald/green, no arrow)
 * - Zero (Debit === Credit): "₹0.00" (neutral grey, no sign, no arrow)
 */
export function getMonthlyNetMovementPresentation(
  netMovement: number,
  options: { minusChar?: string } = {}
): MonthlyNetMovementPresentation {
  const normalized =
    Math.abs(netMovement) < 0.005 || Object.is(netMovement, -0)
      ? 0
      : Math.round(netMovement * 100) / 100;

  if (normalized === 0) {
    return {
      netMovement: 0,
      text: '₹0.00',
      tone: 'neutral',
    };
  }

  const formattedAbs = new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(normalized));

  if (normalized > 0) {
    return {
      netMovement: normalized,
      text: `+${formattedAbs}`,
      tone: 'positive',
    };
  }

  const minusChar = options.minusChar ?? '\u2212'; // Unicode minus '−' by default
  return {
    netMovement: normalized,
    text: `${minusChar}${formattedAbs}`,
    tone: 'negative',
  };
}
