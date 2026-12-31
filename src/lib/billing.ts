import type { Expense, MilkEntry, Payment } from './store';
import { roundQuantity, roundRupees } from './utils';

export type MilkBreakdownType = 'cow' | 'buffalo' | 'mixed';

export interface MilkBreakdownRow {
  type: MilkBreakdownType;
  quantity: number;
  /** Sum of the stored per-entry amounts (never re-priced at the latest rate). */
  amount: number;
  /** Weighted average rate for display purposes only (amount / quantity). */
  rate: number;
}

export interface MilkSummary {
  totalQuantity: number;
  totalAmount: number;
  rows: MilkBreakdownRow[];
}

export function breakdownType(milkType: string): MilkBreakdownType {
  if (milkType === 'cow') return 'cow';
  if (milkType === 'buffalo') return 'buffalo';
  return 'mixed';
}

/**
 * Summarise milk entries using the amount that was actually booked on each entry.
 * This keeps historical bills stable when rates change later.
 */
export function summarizeEntries(entries: MilkEntry[]): MilkSummary {
  const totals: Record<MilkBreakdownType, { quantity: number; amount: number }> = {
    cow: { quantity: 0, amount: 0 },
    buffalo: { quantity: 0, amount: 0 },
    mixed: { quantity: 0, amount: 0 },
  };

  for (const e of entries) {
    const key = breakdownType(e.milkType);
    totals[key].quantity += Number(e.quantity) || 0;
    totals[key].amount += Number(e.amount) || 0;
  }

  const rows: MilkBreakdownRow[] = (['cow', 'buffalo', 'mixed'] as MilkBreakdownType[])
    .filter((type) => totals[type].quantity > 0 || totals[type].amount > 0)
    .map((type) => {
      const quantity = roundQuantity(totals[type].quantity);
      const amount = roundRupees(totals[type].amount);
      return { type, quantity, amount, rate: quantity > 0 ? roundRupees(amount / quantity) : 0 };
    });

  return {
    totalQuantity: roundQuantity(
      totals.cow.quantity + totals.buffalo.quantity + totals.mixed.quantity
    ),
    totalAmount: rows.reduce((sum, row) => sum + row.amount, 0),
    rows,
  };
}

export interface BillSummaryInput {
  customerId: string;
  fromDate: string;
  toDate: string;
  entries: MilkEntry[];
  payments: Payment[];
  expenses: Expense[];
}

export interface BillSummary {
  cycleSummary: MilkSummary;
  /** Dues carried into the cycle (milk before fromDate minus payments/settlements before fromDate). */
  balanceForward: number;
  /** Net payments (payments minus credit settlements) dated on/after fromDate. */
  cyclePaymentsNet: number;
  /** Signed outstanding amount: positive = dues, negative = customer credit. */
  netPayable: number;
}

/**
 * Compute a customer's statement for a date range.
 *
 * - Milk in the cycle is valued from each entry's stored amount (no repricing).
 * - Balance forward = all milk before fromDate minus payments before fromDate
 *   plus credit settlements before fromDate.
 * - Payments / credit settlements dated on or after fromDate are applied to this
 *   statement so a payment recorded today immediately reflects on the open bill.
 * - netPayable always reconciles with the customer's overall stored balance
 *   (when toDate is not earlier than the latest milk entry).
 */
export function computeBillSummary(input: BillSummaryInput): BillSummary {
  const { customerId, fromDate, toDate, entries, payments, expenses } = input;

  if (!fromDate || !toDate || fromDate > toDate) {
    return {
      cycleSummary: summarizeEntries([]),
      balanceForward: 0,
      cyclePaymentsNet: 0,
      netPayable: 0,
    };
  }

  const settlements = expenses.filter(
    (ex) => ex.category === 'customer_credit_settlement' && ex.customerId === customerId
  );

  const cycleEntries = entries.filter(
    (e) => e.customerId === customerId && e.date >= fromDate && e.date <= toDate
  );
  const priorMilk = entries
    .filter((e) => e.customerId === customerId && e.date < fromDate)
    .reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  const priorPaid = payments
    .filter((p) => p.customerId === customerId && p.date < fromDate)
    .reduce((sum, p) => sum + p.amount, 0);
  const priorSettled = settlements
    .filter((s) => s.date < fromDate)
    .reduce((sum, s) => sum + s.amount, 0);

  const balanceForward = roundRupees(priorMilk - priorPaid + priorSettled);

  const paidSinceStart = payments
    .filter((p) => p.customerId === customerId && p.date >= fromDate)
    .reduce((sum, p) => sum + p.amount, 0);
  const settledSinceStart = settlements
    .filter((s) => s.date >= fromDate)
    .reduce((sum, s) => sum + s.amount, 0);

  const cycleSummary = summarizeEntries(cycleEntries);
  const cyclePaymentsNet = roundRupees(paidSinceStart - settledSinceStart);
  const netPayable = roundRupees(
    balanceForward + cycleSummary.totalAmount - cyclePaymentsNet
  );

  return { cycleSummary, balanceForward, cyclePaymentsNet, netPayable };
}
