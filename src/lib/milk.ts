import { roundQuantity, roundRupees } from './utils';

/**
 * How the shopkeeper entered a milk entry:
 * - 'liters': quantity in liters at the customer's per-liter rate
 * - 'rupees': a fixed rupee amount (e.g. "₹50 worth of milk")
 */
export type EntryPricingMode = 'liters' | 'rupees';

/**
 * Value persisted in milk_entries.pricing_method.
 * 'quantity' -> amount is derived from quantity × rate
 * 'amount'   -> amount is the fixed rupee amount entered (stored in entered_amount)
 */
export type StoredPricingMethod = 'quantity' | 'amount';

export interface MilkPricing {
  mode: EntryPricingMode;
  /** Raw value the user typed (liters or rupees). */
  value: number;
  /** Customer rate per liter used for the conversion. */
  rate: number;
  /** Liters to store (rounded to 3 decimals). */
  liters: number;
  /** Amount to book in the ledger (rounded to 2 decimals). */
  amount: number;
  /** What liters × rate works out to (for showing the approximation in ₹ mode). */
  computedAmount: number;
  pricingMethod: StoredPricingMethod;
  /** True when 3-decimal liters × rate cannot reproduce the entered rupees exactly. */
  approxAmount: boolean;
  /** Validation error, or null when the pricing is valid. */
  error: string | null;
}

/**
 * Validate and convert a milk entry into the exact values stored in the database.
 *
 * Liters mode:  liters -> amount = round(liters × rate, 2)
 * Rupees mode:  amount -> liters = round(amount / rate, 3), amount stays exactly as entered
 *
 * Rupees mode loses a tiny amount of accuracy when converted to 3-decimal liters
 * (e.g. ₹10 at ₹70/L ≈ 0.143 L), so the fixed amount is stored separately in
 * milk_entries.entered_amount and becomes the authoritative ledger amount.
 */
export function computeMilkPricing(
  mode: EntryPricingMode,
  value: number,
  rate: number,
): MilkPricing {
  const base: MilkPricing = {
    mode,
    value,
    rate,
    liters: 0,
    amount: 0,
    computedAmount: 0,
    pricingMethod: mode === 'rupees' ? 'amount' : 'quantity',
    approxAmount: false,
    error: null,
  };

  if (!Number.isFinite(rate) || rate <= 0) {
    return { ...base, error: 'Set a rate greater than ₹0 for this customer first.' };
  }
  if (!Number.isFinite(value) || value <= 0) {
    return {
      ...base,
      error: mode === 'rupees'
        ? 'Enter an amount greater than ₹0.'
        : 'Enter a quantity greater than 0 L.',
    };
  }

  if (mode === 'liters') {
    const liters = roundQuantity(value);
    if (liters <= 0) {
      return { ...base, error: 'Quantity must be at least 0.001 L.' };
    }
    const amount = roundRupees(liters * rate);
    return { ...base, liters, amount, computedAmount: amount };
  }

  const amount = roundRupees(value);
  if (amount <= 0) {
    return { ...base, error: 'Enter an amount greater than ₹0.' };
  }
  const liters = roundQuantity(amount / rate);
  if (liters <= 0) {
    const minAmount = roundRupees(rate / 1000);
    return {
      ...base,
      error: `₹${formatRupees(amount)} is too small at ₹${formatRupees(rate)}/L (minimum about ₹${formatRupees(minAmount)}).`,
    };
  }
  const computedAmount = roundRupees(liters * rate);
  return {
    ...base,
    liters,
    amount,
    computedAmount,
    // True when 3-decimal liters × rate cannot reproduce the entered rupees exactly.
    approxAmount: Math.abs(computedAmount - amount) >= 0.005,
  };
}

/**
 * Convenience wrapper for liters-mode entries (used for legacy/derived values).
 */
export function priceLiters(liters: number, rate: number): MilkPricing {
  return computeMilkPricing('liters', liters, rate);
}

/**
 * Format a rupee number for inputs without unnecessary trailing zeros (100 -> "100", 10.5 -> "10.5").
 */
export function formatRupeeInput(amount: number): string {
  if (!Number.isFinite(amount)) return '';
  return String(roundRupees(amount));
}

/**
 * Format a liter number for inputs without unnecessary trailing zeros (2.5 -> "2.5", 0.143 -> "0.143").
 */
export function formatLiterInput(liters: number): string {
  if (!Number.isFinite(liters)) return '';
  return String(roundQuantity(liters));
}

/**
 * Human-friendly text for an entry, e.g. "2.5 L × ₹60/L = ₹150" or "₹50 ≈ 0.833 L at ₹60/L".
 */
export function describeEntry(
  mode: EntryPricingMode,
  liters: number,
  amount: number,
  rate: number,
): string {
  if (mode === 'rupees') {
    return `₹${formatRupees(amount)} (≈ ${formatLiterInput(liters)} L at ₹${formatRupees(rate)}/L)`;
  }
  return `${formatLiterInput(liters)} L × ₹${formatRupees(rate)}/L = ₹${formatRupees(amount)}`;
}

function formatRupees(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = roundRupees(value);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
}
