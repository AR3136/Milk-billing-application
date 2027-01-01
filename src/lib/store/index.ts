import { create } from 'zustand';
import { toast } from 'sonner';
import { createClient } from '../supabase/client';
import { roundQuantity, roundRupees, toLocalDateString } from '../utils';

export type MilkType = 'cow' | 'buffalo' | 'mixed' | 'both';

const PAGE_SIZE = 1000;

// Business settings are stored in localStorage; clear them on logout so the
// next user on a shared device never inherits another farm's details.
const BUSINESS_LOCAL_KEYS = [
  'business_name',
  'business_phone',
  'business_address',
  'rate_cow',
  'rate_buffalo',
  'rate_mixed',
  'whatsapp_greeting',
  'whatsapp_thankyou',
  'whatsapp_no_milk',
  'whatsapp_greeting_mr',
  'whatsapp_thankyou_mr',
  'whatsapp_no_milk_mr',
  'whatsapp_payment_thanks',
  'whatsapp_payment_thanks_mr',
  'toggle_calc',
  'toggle_sms',
  'toggle_backup',
];

function clearBusinessLocalStorage() {
  if (typeof window === 'undefined') return;
  BUSINESS_LOCAL_KEYS.forEach((key) => window.localStorage.removeItem(key));
}

function cleanBalance(value: number): number {
  return Math.abs(value) < 0.01 ? 0 : roundRupees(value);
}

// `entered_amount` is added by the launch hardening migration. Until that SQL
// has been applied, saves fall back to deriving amount from quantity × rate.
let fixedAmountColumnAvailable = true;

function isMissingEnteredAmountColumn(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const message = error.message ?? '';
  return (
    error.code === 'PGRST204' ||
    error.code === '42703' ||
    message.includes('entered_amount')
  );
}

/**
 * Fetch every row of a query in 1000-row pages (PostgREST caps a single response at 1000 rows).
 * Throws on any query error so callers never silently treat a failure as "no data".
 */
async function fetchAllRows<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<T[]> {
  const rows: T[] = [];
  let from = 0;
  // Hard safety ceiling (500k rows) to avoid an infinite loop on a misbehaving server.
  while (from < 500_000) {
    const { data, error } = await fetchPage(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const page = data ?? [];
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return rows;
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  milkType: MilkType;
  // For 'both' type customers, individual rates per type
  rateCow: number;
  rateBuffalo: number;
  rate: number;   // default/display rate (used for non-both types)
  balance: number;
  isActive: boolean;
  messageLanguage?: 'english' | 'marathi';
}

export interface MilkEntry {
  id: string;
  customerId: string;
  customerName: string;
  date: string;
  shift: 'morning' | 'evening';
  quantity: number;
  rate: number;
  amount: number;
  milkType: MilkType;
  /** 'amount' when the entry was recorded as a fixed rupee amount (e.g. ₹50 worth of milk). */
  pricingMethod?: 'quantity' | 'amount';
  /** Whether this entry has been paid (linked to a bill with status 'paid'). */
  isPaid?: boolean;
}

export interface MilkEntryFormData {
  customerId: string;
  customerName: string;
  date: string;
  shift: 'morning' | 'evening';
  quantity: number;
  rate: number;
  milkType: MilkType;
  amount?: number;
  pricingMethod?: 'quantity' | 'amount';
}

export interface MilkEntrySaveResult {
  updated: boolean;
  entry: MilkEntry;
}

interface ExistingMilkEntryRow {
  id: string;
  customer_id: string;
  date: string;
  shift: string;
  quantity: number;
  rate_applied: number;
  amount: number | null;
  milk_type: string | null;
  created_at: string;
}

export interface Payment {
  id: string;
  customerId: string;
  customerName: string;
  amount: number;
  date: string;
  method: 'cash' | 'upi' | 'bank_transfer';
}

export interface Expense {
  id: string;
  category: string;
  description: string;
  amount: number;
  date: string;
  customerId?: string;
}

export interface CurrentUser {
  id: string;
  email: string;
  name: string;
  role: string;
}

interface AppStore {
  customers: Customer[];
  milkEntries: MilkEntry[];
  payments: Payment[];
  expenses: Expense[];
  currentUser: CurrentUser | null;
  isLoading: boolean;
  isSidebarOpen: boolean;
  toggleSidebar: () => void;
  setSidebarOpen: (o: boolean) => void;
  loadCurrentUser: () => Promise<CurrentUser | null>;
  fetchData: () => Promise<void>;
  clearSession: () => void;
  signOut: () => Promise<void>;
  addCustomer: (c: Omit<Customer, 'id' | 'balance'>) => Promise<void>;
  addMilkEntry: (e: MilkEntryFormData) => Promise<MilkEntrySaveResult>;
  checkExistingMilkEntry: (customerId: string, date: string, shift: 'morning' | 'evening', milkType: MilkType) => Promise<MilkEntry | null>;
  addPayment: (p: Omit<Payment, 'id'>) => Promise<void>;
  addExpense: (ex: Omit<Expense, 'id'>) => Promise<void>;
  deleteCustomer: (id: string) => Promise<void>;
  deleteMilkEntry: (id: string) => Promise<void>;
  deletePayment: (id: string) => Promise<void>;
  deleteExpense: (id: string) => Promise<void>;
  updateAllCustomerRates: (cowRate: number, buffaloRate: number, mixedRate: number) => Promise<void>;
  updateCustomer: (id: string, updates: Partial<Omit<Customer, 'id' | 'balance'>>) => Promise<void>;
  deleteUserAccount: () => Promise<void>;
}

export const useAppStore = create<AppStore>((set, get) => ({
  customers: [],
  milkEntries: [],
  payments: [],
  expenses: [],
  currentUser: null,
  isLoading: false,
  isSidebarOpen: false,

  toggleSidebar: () => set((state) => ({ isSidebarOpen: !state.isSidebarOpen })),
  setSidebarOpen: (o) => set({ isSidebarOpen: o }),

  loadCurrentUser: async () => {
    const supabase = createClient();
    try {
      const { data: { user }, error } = await supabase.auth.getUser();
      if (error || !user) {
        set({ currentUser: null });
        return null;
      }
      const cu: CurrentUser = {
        id: user.id,
        email: user.email ?? '',
        name: user.user_metadata?.name ?? user.email ?? 'User',
        // Display-only label. New accounts no longer choose a role at signup.
        role: user.user_metadata?.role ?? 'owner',
      };
      set({ currentUser: cu });
      return cu;
    } catch {
      return null;
    }
  },

  clearSession: () => {
    clearBusinessLocalStorage();
    set({
      customers: [],
      milkEntries: [],
      payments: [],
      expenses: [],
      currentUser: null,
      isLoading: false,
      isSidebarOpen: false,
    });
  },

  signOut: async () => {
    const supabase = createClient();
    try {
      const { error } = await supabase.auth.signOut();
      if (error) console.error('signOut error:', error.message);
    } catch (err: any) {
      console.error('signOut error:', err?.message ?? err);
    }
    get().clearSession();
  },

  fetchData: async () => {
    set({ isLoading: true });
    const supabase = createClient();

    let user = get().currentUser;
    if (!user) {
      user = await get().loadCurrentUser();
    }
    if (!user) {
      // Never keep a previous session's rows in memory once the user is gone.
      set({
        isLoading: false,
        currentUser: null,
        customers: [],
        milkEntries: [],
        payments: [],
        expenses: [],
      });
      return;
    }
    const userId = user.id;

    try {
      // Fetch EVERY row (paginated), ignoring soft-deleted records, with stable ordering for paging.
      const dbCustomers = await fetchAllRows<any>((from, to) =>
        supabase
          .from('customers')
          .select('*')
          .eq('user_id', userId)
          .is('deleted_at', null)
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to)
      );

      const customersList: Customer[] = dbCustomers.map(c => ({
        id: c.id,
        name: c.name,
        phone: c.phone,
        milkType: c.milk_type as MilkType,
        rate: Number(c.rate_per_liter),
        rateCow: Number(c.rate_cow ?? c.rate_per_liter),
        rateBuffalo: Number(c.rate_buffalo ?? c.rate_per_liter),
        balance: 0,
        isActive: c.is_active,
        messageLanguage: c.message_language || 'english',
      }));

      const dbEntries = await fetchAllRows<any>((from, to) =>
        supabase
          .from('milk_entries')
          .select('*')
          .eq('user_id', userId)
          .is('deleted_at', null)
          .order('date', { ascending: false })
          .order('created_at', { ascending: false })
          .order('id', { ascending: true })
          .range(from, to)
      );

      const customerById = new Map(customersList.map(c => [c.id, c]));
      const entriesList: MilkEntry[] = dbEntries.map(e => {
        const cust = customerById.get(e.customer_id);
        return {
          id: e.id,
          customerId: e.customer_id,
          customerName: cust?.name ?? 'Unknown',
          date: e.date,
          shift: e.shift as any,
          quantity: Number(e.quantity),
          rate: Number(e.rate_applied),
          // Keep paise: the DB amount is quantity × rate (or the fixed rupee amount).
          amount: roundRupees(Number(e.amount) || 0),
          milkType: (e.milk_type ?? cust?.milkType ?? 'cow') as MilkType,
          pricingMethod: e.pricing_method === 'amount' ? 'amount' : 'quantity',
          isPaid: false, // Will be updated after fetching bill_line_items
        };
      });

      // Fetch bill_line_items to determine which entries are paid
      // An entry is paid if it's linked to a bill with status 'paid'
      // bill_line_items doesn't have user_id, so we join through bills -> customers
      const dbBillLineItems = await fetchAllRows<any>((from, to) =>
        supabase
          .from('bill_line_items')
          .select('milk_entry_id, bill_id, bills!inner(customer_id)')
          .eq('bills.customer_id', userId)
          .range(from, to)
      );

      // Get unique bill IDs from line items
      const billIds = [...new Set(dbBillLineItems.map(item => item.bill_id))];

      // Fetch bills to check their status
      let paidBillIds = new Set<string>();
      if (billIds.length > 0) {
        const { data: bills } = await supabase
          .from('bills')
          .select('id, status')
          .in('id', billIds)
          .eq('status', 'paid');

        if (bills) {
          paidBillIds = new Set(bills.map(b => b.id));
        }
      }

      // Create a map of milk_entry_id -> isPaid
      const paidEntryIds = new Set<string>();
      for (const item of dbBillLineItems) {
        if (paidBillIds.has(item.bill_id)) {
          paidEntryIds.add(item.milk_entry_id);
        }
      }

      // Update entriesList with isPaid flag
      for (const entry of entriesList) {
        entry.isPaid = paidEntryIds.has(entry.id);
      }

      const dbPayments = await fetchAllRows<any>((from, to) =>
        supabase
          .from('payments')
          .select('*')
          .eq('user_id', userId)
          .is('deleted_at', null)
          .order('payment_date', { ascending: false })
          .order('id', { ascending: true })
          .range(from, to)
      );

      const paymentsList: Payment[] = dbPayments.map(p => {
        const cust = customerById.get(p.customer_id);
        return {
          id: p.id,
          customerId: p.customer_id,
          customerName: cust?.name ?? 'Unknown',
          amount: Number(p.amount),
          date: p.payment_date?.slice(0, 10) ?? '',
          method: p.payment_method as any,
        };
      });

      const dbExpenses = await fetchAllRows<any>((from, to) =>
        supabase
          .from('expenses')
          .select('*')
          .eq('user_id', userId)
          .is('deleted_at', null)
          .order('date', { ascending: false })
          .order('id', { ascending: true })
          .range(from, to)
      );

      const expensesList: Expense[] = dbExpenses.map(ex => ({
        id: ex.id,
        category: ex.category,
        description: ex.description,
        amount: Number(ex.amount),
        date: ex.date,
        customerId: ex.customer_id || undefined,
      }));

      // Sum per customer in a single pass (avoids O(customers × entries) rescans).
      const milkByCustomer = new Map<string, number>();
      for (const e of entriesList) {
        milkByCustomer.set(e.customerId, (milkByCustomer.get(e.customerId) ?? 0) + (e.amount || 0));
      }
      const paidByCustomer = new Map<string, number>();
      for (const p of paymentsList) {
        paidByCustomer.set(p.customerId, (paidByCustomer.get(p.customerId) ?? 0) + p.amount);
      }
      const settledByCustomer = new Map<string, number>();
      for (const ex of expensesList) {
        if (ex.category !== 'customer_credit_settlement' || !ex.customerId) continue;
        settledByCustomer.set(ex.customerId, (settledByCustomer.get(ex.customerId) ?? 0) + ex.amount);
      }

      const updatedCustomers = customersList.map(c => {
        const totalMilk = milkByCustomer.get(c.id) ?? 0;
        const totalPaid = paidByCustomer.get(c.id) ?? 0;
        const totalCreditSettle = settledByCustomer.get(c.id) ?? 0;
        // Credit settlements represent credit already used up, so they reduce the
        // effective payments (equivalent to adding back to dues).
        const rawBalance = totalMilk - (totalPaid - totalCreditSettle);
        return { ...c, balance: cleanBalance(rawBalance) };
      });

      set({
        customers: updatedCustomers,
        milkEntries: entriesList,
        payments: paymentsList,
        expenses: expensesList,
        isLoading: false,
      });
    } catch (err: any) {
      // Keep the previous data visible; never silently recompute balances from empty lists.
      console.error('fetchData error:', err?.message ?? err);
      toast.error('Could not load your data. Please check your connection and try again.');
      set({ isLoading: false });
    }
  },

  addCustomer: async (c) => {
    const supabase = createClient();
    const user = get().currentUser;
    if (!user) throw new Error('Not authenticated');

    if (!c.name?.trim()) throw new Error('Customer name is required.');
    if (!c.phone?.trim()) throw new Error('Customer phone number is required.');
    const isBoth = c.milkType === 'both';
    if (isBoth) {
      if (!(Number(c.rateCow) > 0) || !(Number(c.rateBuffalo) > 0)) {
        throw new Error('Cow and buffalo rates must be greater than ₹0.');
      }
    } else if (!(Number(c.rate) > 0)) {
      throw new Error('Rate per liter must be greater than ₹0.');
    }

    const { data: inserted, error } = await supabase
      .from('customers')
      .insert([{
        user_id: user.id,
        name: c.name,
        phone: c.phone,
        milk_type: c.milkType,
        rate_per_liter: c.rate,
        rate_cow: c.rateCow,
        rate_buffalo: c.rateBuffalo,
        default_quantity: 5.0,
        is_active: c.isActive,
        message_language: c.messageLanguage || 'english',
      }])
      .select()
      .single();

    if (error) throw new Error(error.message);

    const mapped: Customer = {
      id: inserted.id,
      name: inserted.name,
      phone: inserted.phone,
      milkType: inserted.milk_type as MilkType,
      rate: Number(inserted.rate_per_liter),
      rateCow: Number(inserted.rate_cow ?? inserted.rate_per_liter),
      rateBuffalo: Number(inserted.rate_buffalo ?? inserted.rate_per_liter),
      balance: 0,
      isActive: inserted.is_active,
      messageLanguage: inserted.message_language || c.messageLanguage || 'english',
    };
    set((state) => ({ customers: [...state.customers, mapped] }));
  },

  addMilkEntry: async (e) => {
    const supabase = createClient();
    const user = get().currentUser;
    if (!user) throw new Error('Not authenticated');

    const customerId = e.customerId;
    const isValidUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(customerId);
    if (!isValidUUID) throw new Error('Invalid customer selected. Please pick a valid customer.');

    if (!e.date || !/^\d{4}-\d{2}-\d{2}$/.test(e.date)) {
      throw new Error('Please choose a valid date.');
    }
    if (e.shift !== 'morning' && e.shift !== 'evening') {
      throw new Error('Please choose a valid shift.');
    }

    // Resolve the customer from the database so ownership, milk type and the
    // per-liter rate are authoritative (never trust a stale or spoofed client rate).
    const { data: custRow, error: custErr } = await supabase
      .from('customers')
      .select('id, name, milk_type, rate_per_liter, rate_cow, rate_buffalo')
      .eq('id', e.customerId)
      .eq('user_id', user.id)
      .is('deleted_at', null)
      .maybeSingle();

    if (custErr) {
      console.error('Customer lookup failed:', custErr.message);
      throw new Error('Could not verify the customer. Please refresh and try again.');
    }
    if (!custRow) {
      throw new Error('Customer not found. Please refresh and try again.');
    }

    const customerName: string = custRow.name ?? e.customerName;
    let milkType: MilkType;
    let rate: number;
    if (custRow.milk_type === 'both') {
      const useBuffalo = e.milkType === 'buffalo';
      milkType = useBuffalo ? 'buffalo' : 'cow';
      rate = Number(useBuffalo ? custRow.rate_buffalo : custRow.rate_cow);
    } else {
      milkType = (custRow.milk_type ?? e.milkType) as MilkType;
      rate = Number(custRow.rate_per_liter);
      if (!(rate > 0)) {
        // Fallback for older rows that only have the type-specific rate set.
        rate = milkType === 'cow'
          ? Number(custRow.rate_cow)
          : milkType === 'buffalo'
            ? Number(custRow.rate_buffalo)
            : 0;
      }
    }
    if (!Number.isFinite(rate) || rate <= 0) {
      throw new Error(`Set a rate greater than ₹0 for ${customerName} before logging milk.`);
    }

    const pricingMethod: 'quantity' | 'amount' = e.pricingMethod === 'amount' ? 'amount' : 'quantity';
    let quantity: number;
    let fixedAmount: number | null = null;

    if (pricingMethod === 'amount') {
      // Fixed rupee purchase: the amount is authoritative, liters are derived.
      const rawAmount = Number(e.amount ?? Number(e.quantity) * rate);
      fixedAmount = roundRupees(rawAmount);
      if (!Number.isFinite(fixedAmount) || fixedAmount <= 0) {
        throw new Error('Amount must be greater than ₹0.');
      }
      quantity = roundQuantity(fixedAmount / rate);
      if (quantity <= 0) {
        throw new Error(`₹${fixedAmount} is too small at ₹${rate}/L.`);
      }
    } else {
      quantity = roundQuantity(Number(e.quantity));
      if (!Number.isFinite(quantity) || quantity <= 0) {
        throw new Error('Quantity must be greater than 0 liters.');
      }
    }

    const calculatedAmount = roundRupees(pricingMethod === 'amount' ? fixedAmount! : quantity * rate);
    const finalizedStatuses = ['sent', 'paid', 'partially_paid', 'overdue'];

    // milk_entries has a unique key on (customer_id, date, shift, milk_type).
    // Look up any existing row for that key (including soft-deleted ones, which
    // still occupy the unique slot) so a re-save updates instead of failing 23505.
    const findExisting = async (): Promise<ExistingMilkEntryRow | null> => {
      const { data, error } = await supabase
        .from('milk_entries')
        .select('*')
        .eq('user_id', user.id)
        .eq('customer_id', e.customerId)
        .eq('date', e.date)
        .eq('shift', e.shift)
        .eq('milk_type', milkType)
        .order('created_at', { ascending: false })
        .limit(1);
      if (error) {
        console.error('Existing milk entry lookup failed:', error.message);
        throw new Error('Could not check for an existing entry. Please try again.');
      }
      return data && data.length > 0 ? data[0] : null;
    };

    /**
     * Update an entry. When the entered_amount column exists (after the launch
     * migration), fixed rupee amounts are stored exactly; otherwise we fall back
     * to quantity × rate (legacy behaviour) and remember the column is absent.
     */
    const updateEntryRow = async (id: string) => {
      const baseUpdate = {
        quantity,
        rate_applied: rate,
        pricing_method: pricingMethod,
        shift: e.shift,
        deleted_at: null,
      };
      if (fixedAmountColumnAvailable) {
        const { data, error } = await supabase
          .from('milk_entries')
          .update({ ...baseUpdate, entered_amount: fixedAmount })
          .eq('id', id)
          .eq('user_id', user.id)
          .select()
          .single();
        if (!error) return data;
        if (!isMissingEnteredAmountColumn(error)) {
          console.error('Milk entry update failed:', error.message);
          throw new Error('Could not save the milk entry. Please try again.');
        }
        // Column not added yet → retry without it.
        fixedAmountColumnAvailable = false;
      }
      const { data, error } = await supabase
        .from('milk_entries')
        .update(baseUpdate)
        .eq('id', id)
        .eq('user_id', user.id)
        .select()
        .single();
      if (error) {
        console.error('Milk entry update failed:', error.message);
        throw new Error('Could not save the milk entry. Please try again.');
      }
      return data;
    };

    const toMilkEntry = (row: any): MilkEntry => ({
      id: row.id,
      customerId: row.customer_id,
      customerName,
      date: row.date,
      shift: row.shift as any,
      quantity: Number(row.quantity),
      rate: Number(row.rate_applied),
      amount: roundRupees(Number(row.amount ?? calculatedAmount)),
      milkType: (row.milk_type ?? milkType) as MilkType,
      pricingMethod: row.pricing_method === 'amount' ? 'amount' : 'quantity',
    });

    const applyUpdate = async (existing: ExistingMilkEntryRow): Promise<MilkEntrySaveResult> => {
      // 1. Verify the entry is not locked into a finalized bill
      const { data: lineItems, error: lineErr } = await supabase
        .from('bill_line_items')
        .select('id, bill_id')
        .eq('milk_entry_id', existing.id);

      if (lineErr) throw new Error(lineErr.message);

      if (lineItems && lineItems.length > 0) {
        const billIds = lineItems.map(item => item.bill_id);
        const { data: bills, error: billsErr } = await supabase
          .from('bills')
          .select('status, bill_number')
          .in('id', billIds)
          .is('deleted_at', null);

        if (billsErr) throw new Error(billsErr.message);

        const finalizedBill = bills?.find(b => finalizedStatuses.includes(b.status));
        if (finalizedBill) {
          throw new Error(`This customer already has an entry for this date, shift and milk type, and it belongs to a finalized bill (${finalizedBill.bill_number}). Reopen or cancel the bill before changing it.`);
        }
      }

      // 2. Update the existing entry (restores it if it had been soft-deleted)
      const updated = await updateEntryRow(existing.id);

      // 3. Keep draft/generated bill line items and totals in sync
      if (lineItems && lineItems.length > 0) {
        for (const lineItem of lineItems) {
          const { error: lineUpdateErr } = await supabase
            .from('bill_line_items')
            .update({
              quantity: updated.quantity,
              rate: updated.rate_applied,
              amount: updated.amount,
            })
            .eq('id', lineItem.id);

          if (lineUpdateErr) throw new Error(lineUpdateErr.message);

          const { data: remainingItems, error: remainingErr } = await supabase
            .from('bill_line_items')
            .select('quantity, amount')
            .eq('bill_id', lineItem.bill_id);

          if (remainingErr) throw new Error(remainingErr.message);

          const newQty = remainingItems?.reduce((sum, item) => sum + Number(item.quantity), 0) || 0;
          const newAmt = remainingItems?.reduce((sum, item) => sum + Number(item.amount), 0) || 0;

          const { data: billData, error: billErr } = await supabase
            .from('bills')
            .select('balance_forward')
            .eq('id', lineItem.bill_id)
            .single();

          if (billErr) throw new Error(billErr.message);

          const balForward = Number(billData?.balance_forward || 0);

          const { error: billUpdateErr } = await supabase
            .from('bills')
            .update({
              total_quantity: newQty,
              total_amount: newAmt,
              net_payable: newAmt + balForward,
            })
            .eq('id', lineItem.bill_id);

          if (billUpdateErr) throw new Error(billUpdateErr.message);
        }
      }

      const entry = toMilkEntry(updated);
      const oldAmount = roundRupees(Number(existing.amount ?? 0));

      set((state) => ({
        milkEntries: state.milkEntries.some(item => item.id === entry.id)
          ? state.milkEntries.map(item => (item.id === entry.id ? entry : item))
          : [entry, ...state.milkEntries],
        customers: state.customers.map(cust => {
          if (cust.id !== customerId) return cust;
          return { ...cust, balance: cleanBalance(cust.balance + (entry.amount - oldAmount)) };
        }),
      }));

      return { updated: true, entry };
    };

    // Update path: an entry already exists for this customer/date/shift/milk type
    const existing = await findExisting();
    if (existing) return applyUpdate(existing);

    // Insert path: brand new entry
    const insertEntryRow = async () => {
      const baseRecord = {
        customer_id: customerId,
        user_id: user.id,
        date: e.date,
        shift: e.shift,
        quantity,
        rate_applied: rate,
        milk_type: milkType,
        pricing_method: pricingMethod,
      };
      if (fixedAmountColumnAvailable) {
        const { data, error } = await supabase
          .from('milk_entries')
          .insert([{ ...baseRecord, entered_amount: fixedAmount }])
          .select()
          .single();
        if (!error) return { data, error: null };
        if (!isMissingEnteredAmountColumn(error)) return { data: null, error };
        fixedAmountColumnAvailable = false;
      }
      return await supabase
        .from('milk_entries')
        .insert([baseRecord])
        .select()
        .single();
    };

    const { data: inserted, error } = await insertEntryRow();

    if (error || !inserted) {
      // Another save created the same key in the meantime → update it instead
      if (error?.code === '23505') {
        const raced = await findExisting();
        if (raced) return applyUpdate(raced);
      }
      console.error('Milk entry insert failed:', error?.message ?? 'no row returned');
      throw new Error('Could not save the milk entry. Please try again.');
    }

    const newEntry = toMilkEntry(inserted);

    set((state) => ({
      milkEntries: [newEntry, ...state.milkEntries],
      customers: state.customers.map(cust =>
        cust.id === customerId
          ? { ...cust, balance: cleanBalance(cust.balance + newEntry.amount) }
          : cust
      ),
    }));

    return { updated: false, entry: newEntry };
  },

  checkExistingMilkEntry: async (customerId: string, date: string, shift: 'morning' | 'evening', milkType: MilkType) => {
    const supabase = createClient();
    const user = get().currentUser;
    if (!user) throw new Error('Not authenticated');

    const { data, error } = await supabase
      .from('milk_entries')
      .select('*')
      .eq('user_id', user.id)
      .eq('customer_id', customerId)
      .eq('date', date)
      .eq('shift', shift)
      .eq('milk_type', milkType)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(1);

    if (error) {
      console.error('Existing milk entry lookup failed:', error.message);
      throw new Error('Could not check for an existing entry. Please try again.');
    }
    return data && data.length > 0 ? {
      id: data[0].id,
      customerId: data[0].customer_id,
      customerName: '',
      date: data[0].date,
      shift: data[0].shift,
      quantity: Number(data[0].quantity),
      rate: Number(data[0].rate_applied),
      amount: roundRupees(Number(data[0].amount) || 0),
      milkType: data[0].milk_type as MilkType,
      pricingMethod: data[0].pricing_method === 'amount' ? 'amount' : 'quantity',
      isPaid: false,
    } : null;
  },

  addPayment: async (p) => {
    const supabase = createClient();
    const user = get().currentUser;
    if (!user) throw new Error('Not authenticated');

    const isValidUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(p.customerId);
    if (!isValidUUID) throw new Error('Invalid customer selected.');

    const amount = roundRupees(Number(p.amount));
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error('Payment amount must be greater than ₹0.');
    }
    if (!p.date || !/^\d{4}-\d{2}-\d{2}$/.test(p.date)) {
      throw new Error('Please choose a valid payment date.');
    }
    if (p.date > toLocalDateString()) {
      throw new Error('Payment date cannot be in the future.');
    }
    const ownedCustomer = get().customers.find((c) => c.id === p.customerId);
    if (!ownedCustomer) {
      throw new Error('Customer not found. Please refresh and try again.');
    }

    const { data: inserted, error } = await supabase
      .from('payments')
      .insert([{
        customer_id: p.customerId,
        user_id: user.id,
        amount,
        payment_date: new Date(`${p.date}T00:00:00.000Z`).toISOString(),
        payment_method: p.method,
      }])
      .select()
      .single();

    if (error) throw new Error(error.message);

    const newPayment: Payment = {
      id: inserted.id,
      customerId: inserted.customer_id,
      customerName: ownedCustomer.name,
      amount: roundRupees(Number(inserted.amount)),
      date: inserted.payment_date?.slice(0, 10) ?? p.date,
      method: inserted.payment_method as any,
    };

    set((state) => ({
      payments: [newPayment, ...state.payments],
      customers: state.customers.map(cust => {
        if (cust.id === p.customerId) {
          return { ...cust, balance: cleanBalance(cust.balance - amount) };
        }
        return cust;
      }),
    }));
  },

  addExpense: async (ex) => {
    const supabase = createClient();
    const user = get().currentUser;
    if (!user) throw new Error('Not authenticated');

    const amount = roundRupees(Number(ex.amount));
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error('Amount must be greater than ₹0.');
    }
    if (!ex.date || !/^\d{4}-\d{2}-\d{2}$/.test(ex.date)) {
      throw new Error('Please choose a valid date.');
    }
    if (ex.date > toLocalDateString()) {
      throw new Error('Expense date cannot be in the future.');
    }
    if (!ex.description || !String(ex.description).trim()) {
      throw new Error('Please enter a description.');
    }

    if (ex.category === 'customer_credit_settlement') {
      if (!ex.customerId) throw new Error('Please select a customer to settle credit.');
      const cust = get().customers.find(c => c.id === ex.customerId);
      if (!cust) throw new Error('Customer not found. Please refresh and try again.');
      const availableCredit = Math.max(0, -(cust.balance || 0));
      if (availableCredit <= 0.005) {
        throw new Error(`${cust.name} has no available credit to settle.`);
      }
      if (amount > availableCredit + 0.005) {
        throw new Error(
          `Settlement cannot exceed the available credit of ₹${availableCredit.toFixed(2)}.`
        );
      }
    }

    const { data: inserted, error } = await supabase
      .from('expenses')
      .insert([{
        user_id: user.id,
        category: ex.category,
        description: ex.description,
        amount,
        date: ex.date,
        customer_id: ex.customerId || null,
      }])
      .select()
      .single();

    if (error) throw new Error(error.message);

    const newExpense: Expense = {
      id: inserted.id,
      category: inserted.category,
      description: inserted.description,
      amount: Number(inserted.amount),
      date: inserted.date,
      customerId: inserted.customer_id || undefined,
    };
    set((state) => ({ expenses: [newExpense, ...state.expenses] }));
    await get().fetchData();
  },

  deleteCustomer: async (id) => {
    const supabase = createClient();
    const user = get().currentUser;
    if (!user) throw new Error('Not authenticated');

    // Enforce sole validation rule: Outstanding balance must be exactly 0
    const currentCustomer = get().customers.find(c => c.id === id);
    if (currentCustomer && Math.abs(currentCustomer.balance) > 0.01) {
      throw new Error(`Cannot delete customer: Outstanding balance must be ₹0.00. Current: ₹${currentCustomer.balance.toFixed(2)}.`);
    }

    // 1. Get all milk entries for this customer to delete referencing bill line items
    const { data: customerEntries, error: fetchEntriesErr } = await supabase
      .from('milk_entries')
      .select('id')
      .eq('user_id', user.id)
      .eq('customer_id', id);

    if (fetchEntriesErr) throw new Error(`Failed to check customer entries: ${fetchEntriesErr.message}`);

    if (customerEntries && customerEntries.length > 0) {
      const entryIds = customerEntries.map(e => e.id);
      const { error: delLineItemsErr } = await supabase
        .from('bill_line_items')
        .delete()
        .in('milk_entry_id', entryIds);
      if (delLineItemsErr) throw new Error(`Failed to delete bill details: ${delLineItemsErr.message}`);
    }

    // 2. Delete customer's bills
    const { error: delBillsErr } = await supabase
      .from('bills')
      .delete()
      .eq('customer_id', id);
    if (delBillsErr) throw new Error(`Failed to delete customer invoices: ${delBillsErr.message}`);

    // 3. Delete customer's milk entries
    const { error: delEntriesErr } = await supabase
      .from('milk_entries')
      .delete()
      .eq('customer_id', id)
      .eq('user_id', user.id);
    if (delEntriesErr) throw new Error(`Failed to delete customer milk entries: ${delEntriesErr.message}`);

    // 4. Delete customer's payments
    const { error: delPaymentsErr } = await supabase
      .from('payments')
      .delete()
      .eq('customer_id', id)
      .eq('user_id', user.id);
    if (delPaymentsErr) throw new Error(`Failed to delete customer payments: ${delPaymentsErr.message}`);

    // 5. Delete credit-settlement expenses linked to this customer (expenses.customer_id)
    const { error: delExpensesErr } = await supabase
      .from('expenses')
      .delete()
      .eq('customer_id', id)
      .eq('user_id', user.id);
    if (delExpensesErr) throw new Error(`Failed to delete customer credit settlements: ${delExpensesErr.message}`);

    // 6. Perform customer deletion
    const { error: softDelErr } = await supabase
      .from('customers')
      .update({ deleted_at: new Date().toISOString(), is_active: false })
      .eq('id', id)
      .eq('user_id', user.id);

    if (softDelErr) {
      const { error: hardDelErr } = await supabase
        .from('customers')
        .delete()
        .eq('id', id)
        .eq('user_id', user.id);
      if (hardDelErr) throw new Error(`Failed to delete customer: ${hardDelErr.message}`);
    }

    // Update local state (drop every row that belonged to this customer)
    set((state) => ({
      customers: state.customers.filter(c => c.id !== id),
      milkEntries: state.milkEntries.filter(e => e.customerId !== id),
      payments: state.payments.filter(p => p.customerId !== id),
      expenses: state.expenses.filter(ex => ex.customerId !== id),
    }));
  },

  updateCustomer: async (id, updates) => {
    const supabase = createClient();
    const user = get().currentUser;
    if (!user) throw new Error('Not authenticated');

    if (updates.milkType) {
      if (updates.milkType === 'both') {
        if (!(Number(updates.rateCow) > 0) || !(Number(updates.rateBuffalo) > 0)) {
          throw new Error('Cow and buffalo rates must be greater than ₹0.');
        }
      } else if (!(Number(updates.rate) > 0)) {
        throw new Error('Rate per liter must be greater than ₹0.');
      }
    }

    const { error } = await supabase
      .from('customers')
      .update({
        name: updates.name,
        phone: updates.phone,
        milk_type: updates.milkType,
        rate_per_liter: updates.rate,
        rate_cow: updates.rateCow,
        rate_buffalo: updates.rateBuffalo,
        is_active: updates.isActive,
        message_language: updates.messageLanguage,
      })
      .eq('id', id)
      .eq('user_id', user.id);

    if (error) throw new Error(error.message);
    await get().fetchData();
  },

  updateAllCustomerRates: async (cowRate, buffaloRate, mixedRate) => {
    const supabase = createClient();
    const user = get().currentUser;
    if (!user) throw new Error('Not authenticated');

    const [cow, buffalo, mixed] = [cowRate, buffaloRate, mixedRate].map(Number);
    if (![cow, buffalo, mixed].every((r) => Number.isFinite(r) && r > 0)) {
      throw new Error('Cow, buffalo and mixed rates must all be greater than ₹0.');
    }

    // Every update MUST be scoped to the signed-in user's own customers.
    const updates: Array<{ milkType: string; payload: Record<string, number> }> = [
      { milkType: 'cow', payload: { rate_per_liter: cow, rate_cow: cow } },
      { milkType: 'buffalo', payload: { rate_per_liter: buffalo, rate_buffalo: buffalo } },
      { milkType: 'mixed', payload: { rate_per_liter: mixed } },
      { milkType: 'both', payload: { rate_cow: cow, rate_buffalo: buffalo } },
    ];

    for (const u of updates) {
      const { error } = await supabase
        .from('customers')
        .update(u.payload)
        .eq('user_id', user.id)
        .eq('milk_type', u.milkType)
        .is('deleted_at', null);
      if (error) {
        throw new Error(`Failed to update ${u.milkType} customer rates: ${error.message}`);
      }
    }

    // Reload from the database so local state exactly matches what was saved.
    await get().fetchData();
  },

  deleteMilkEntry: async (id) => {
    const supabase = createClient();
    const user = get().currentUser;
    if (!user) throw new Error('Not authenticated');

    // 1. Verify if milk entry belongs to a finalized bill
    const { data: lineItems, error: lineErr } = await supabase
      .from('bill_line_items')
      .select('bill_id')
      .eq('milk_entry_id', id);

    if (lineErr) throw new Error(lineErr.message);

    if (lineItems && lineItems.length > 0) {
      const billIds = lineItems.map(item => item.bill_id);
      
      const { data: bills, error: billsErr } = await supabase
        .from('bills')
        .select('status, bill_number')
        .in('id', billIds)
        .is('deleted_at', null);

      if (billsErr) throw new Error(billsErr.message);

      const finalizedStatuses = ['sent', 'paid', 'partially_paid', 'overdue'];
      const finalizedBill = bills?.find(b => finalizedStatuses.includes(b.status));

      if (finalizedBill) {
        throw new Error(`Cannot delete: This entry belongs to a finalized bill (${finalizedBill.bill_number}). Finalized bills must be reopened or cancelled before modifying associated entries.`);
      }

      // Deleting line item association for draft/generated bills
      const { error: deleteLinesErr } = await supabase
        .from('bill_line_items')
        .delete()
        .eq('milk_entry_id', id);

      if (deleteLinesErr) throw new Error(deleteLinesErr.message);

      // Recalculate affected bills (every step checked so a failed recalculation
      // is surfaced instead of silently leaving a bill with stale totals).
      for (const billId of billIds) {
        const { data: remainingItems, error: itemsErr } = await supabase
          .from('bill_line_items')
          .select('quantity, amount')
          .eq('bill_id', billId);
        if (itemsErr) throw new Error(`Failed to recalculate bill: ${itemsErr.message}`);

        const newQty = roundQuantity(
          (remainingItems || []).reduce((sum, item) => sum + (Number(item.quantity) || 0), 0)
        );
        const newAmt = roundRupees(
          (remainingItems || []).reduce((sum, item) => sum + (Number(item.amount) || 0), 0)
        );

        const { data: billData, error: billErr } = await supabase
          .from('bills')
          .select('balance_forward')
          .eq('id', billId)
          .single();
        if (billErr) throw new Error(`Failed to recalculate bill: ${billErr.message}`);

        const balForward = roundRupees(Number(billData?.balance_forward) || 0);

        const { error: billUpdateErr } = await supabase
          .from('bills')
          .update({
            total_quantity: newQty,
            total_amount: newAmt,
            net_payable: roundRupees(newAmt + balForward),
          })
          .eq('id', billId);
        if (billUpdateErr) throw new Error(`Failed to recalculate bill: ${billUpdateErr.message}`);
      }
    }

    // 2. Perform the deletion of the milk entry
    const { error: entryDelErr } = await supabase
      .from('milk_entries')
      .delete()
      .eq('id', id)
      .eq('user_id', user.id);

    if (entryDelErr) {
      console.error('Delete milk entry failed:', entryDelErr.message);
      throw new Error('Could not delete the milk entry. Please try again.');
    }

    // 3. Automatically reload state & recalculate everything dynamically
    await get().fetchData();
  },

  deletePayment: async (id) => {
    const supabase = createClient();
    const user = get().currentUser;
    if (!user) throw new Error('Not authenticated');
    const payment = get().payments.find(p => p.id === id);
    if (!payment) return;

    const { error } = await supabase
      .from('payments')
      .delete()
      .eq('id', id)
      .eq('user_id', user.id);

    if (error) {
      console.error('Delete payment failed:', error.message);
      throw new Error('Could not delete the payment. Please try again.');
    }

    set((state) => ({
      payments: state.payments.filter(p => p.id !== id),
      customers: state.customers.map(cust =>
        cust.id === payment.customerId
          ? { ...cust, balance: cleanBalance(cust.balance + payment.amount) }
          : cust
      ),
    }));
  },

  deleteExpense: async (id) => {
    const supabase = createClient();
    const user = get().currentUser;
    if (!user) throw new Error('Not authenticated');
    const expense = get().expenses.find(ex => ex.id === id);

    const { error } = await supabase
      .from('expenses')
      .delete()
      .eq('id', id)
      .eq('user_id', user.id);

    if (error) {
      console.error('Delete expense failed:', error.message);
      throw new Error('Could not delete the expense. Please try again.');
    }

    set((state) => ({
      expenses: state.expenses.filter(ex => ex.id !== id),
      // Removing a credit settlement gives the customer their credit back.
      customers:
        expense?.category === 'customer_credit_settlement' && expense.customerId
          ? state.customers.map(cust =>
              cust.id === expense.customerId
                ? { ...cust, balance: cleanBalance(cust.balance + expense.amount) }
                : cust
            )
          : state.customers,
    }));
  },

  deleteUserAccount: async () => {
    const supabase = createClient();
    // Try executing RPC
    const { error: rpcErr } = await supabase.rpc('delete_user_account');
    if (rpcErr) throw new Error(rpcErr.message);

    // Sign out session and wipe in-memory + local business settings
    await get().signOut();
  },
}));
