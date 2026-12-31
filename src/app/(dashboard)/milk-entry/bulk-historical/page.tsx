'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { DashboardLayoutShell } from '@/components/layout';
import { Button, Badge } from '@/components/ui';
import { useAppStore } from '@/lib/store';
import type { MilkEntryFormData, MilkType } from '@/lib/store';
import { createClient } from '@/lib/supabase/client';
import { roundQuantity, roundRupees } from '@/lib/utils';
import { computeMilkPricing, formatLiterInput } from '@/lib/milk';
import { toast } from 'sonner';
import {
  Calendar, ChevronDown, Search, Loader2, Save, AlertTriangle,
  Sun, Moon, Info, CheckSquare, Square, X, RefreshCw, Trash
} from 'lucide-react';

// ─── Constants ───────────────────────────────────────────────────────────────

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

type EntryStatus = 'normal' | 'holiday' | 'absent' | 'no_collection' | 'skip';
type PricingMethod = 'by_quantity' | 'by_amount';

const STATUS_CONFIG: Record<EntryStatus, { label: string; color: string; short: string }> = {
  normal:        { label: 'Normal',        short: 'Normal', color: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400' },
  holiday:       { label: 'Holiday',       short: 'Holiday', color: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400' },
  absent:        { label: 'Absent',        short: 'Absent',  color: 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400' },
  no_collection: { label: 'No Collection', short: 'No Coll', color: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400' },
  skip:          { label: 'Skip',          short: 'Skip',    color: 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400' },
};

// ─── Types ────────────────────────────────────────────────────────────────────

type CellMilkType = 'cow' | 'buffalo' | 'mixed';

interface ShiftData {
  status: EntryStatus;
  pricingMethod: PricingMethod;
  milkType: CellMilkType;
  /** Shift this cell saves under (explicit so changing filters can never mis-file an entry). */
  shift: 'morning' | 'evening';
  quantity: string;
  rate: string;
  amount: string;
  existingId: string | null;
}

interface DayRow {
  date: string;
  dayNum: number;
  dayName: string;
  morning: ShiftData;
  evening: ShiftData;
  remarks: string;
  selected: boolean;
}

interface BulkMilkRecord {
  customer_id: string;
  user_id: string;
  date: string;
  shift: 'morning' | 'evening';
  quantity: number;
  rate_applied: number;
  milk_type: CellMilkType;
  pricing_method: 'quantity' | 'amount';
  entered_amount?: number | null;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getDaysInMonth(year: number, month: number) {
  return new Date(year, month, 0).getDate();
}

function makeDateStr(year: number, month: number, day: number) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function existingKey(date: string, shift: string, milkType: string): string {
  return `${date}|${shift}|${milkType}`;
}

/** Preview amount for a cell (what would be booked if this cell is saved). */
function computeAmountForShift(s: ShiftData): number {
  if (s.status !== 'normal') return 0;
  const rate = parseFloat(s.rate);
  if (!Number.isFinite(rate) || rate <= 0) return 0;
  if (s.pricingMethod === 'by_amount') {
    const amt = parseFloat(s.amount);
    return Number.isFinite(amt) && amt > 0 ? roundRupees(amt) : 0;
  }
  const qty = parseFloat(s.quantity);
  if (!Number.isFinite(qty) || qty <= 0) return 0;
  return roundRupees(roundQuantity(qty) * rate);
}

function makeDefaultShift(
  shift: 'morning' | 'evening',
  milkType: CellMilkType,
  rate: string,
  existingId: string | null = null,
): ShiftData {
  return {
    status: 'normal',
    pricingMethod: 'by_quantity',
    milkType,
    shift,
    quantity: '',
    rate,
    amount: '',
    existingId,
  };
}

// `entered_amount` arrives with the launch hardening migration. Bulk saves fall
// back to derived amounts (quantity × rate) until that SQL has been applied.
let bulkEnteredAmountColumnAvailable = true;
function isMissingEnteredAmountColumn(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const message = error.message ?? '';
  return error.code === 'PGRST204' || error.code === '42703' || message.includes('entered_amount');
}

function customerRateForMilkType(cust: { milkType: MilkType; rate: number; rateCow?: number; rateBuffalo?: number } | undefined, milkType: CellMilkType): string {
  if (!cust) return '';
  if (cust.milkType === 'both') {
    if (milkType === 'cow') return String(cust.rateCow || cust.rate || '');
    if (milkType === 'buffalo') return String(cust.rateBuffalo || cust.rate || '');
    return String(cust.rate || '');
  }
  return String(cust.rate || (milkType === 'cow' ? cust.rateCow : milkType === 'buffalo' ? cust.rateBuffalo : 0) || '');
}

function formatMoney(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

// ─── Sub-navigation (shared between Daily Entry and Bulk Historical) ───────────

function MilkEntrySubNav() {
  const pathname = usePathname();
  const normalizedPathname = pathname.replace(/\/$/, '');
  const tabs = [
    { href: '/milk-entry',            label: 'Daily Entry' },
    { href: '/milk-entry/bulk-historical', label: 'Bulk Historical Entry' },
  ];
  return (
    <div className="flex gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl mb-5 w-fit">
      {tabs.map(tab => (
        <Link
          key={tab.href}
          href={tab.href}
          className={`px-4 py-2 rounded-lg text-xs font-semibold transition-all duration-200 ${
            normalizedPathname === tab.href.replace(/\/$/, '')
              ? 'bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100 shadow-sm'
              : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
          }`}
        >
          {tab.label}
        </Link>
      ))}
    </div>
  );
}

// ─── Shift Input Cell (used in desktop table rows) ────────────────────────────

interface ShiftCellProps {
  shift: ShiftData;
  shiftKey: 'morning' | 'evening';
  onChange: (field: keyof ShiftData, value: string) => void;
  disabled?: boolean;
  allowedMilkTypes?: CellMilkType[];
}

function ShiftCell({ shift, shiftKey, onChange, disabled, allowedMilkTypes = ['cow', 'buffalo', 'mixed'] }: ShiftCellProps) {
  const isSkipped = shift.status !== 'normal';
  const hasDup = !!shift.existingId;
  const amountPreview = computeAmountForShift(shift);
  const rateValue = parseFloat(shift.rate);
  const rightAmount = shift.pricingMethod === 'by_amount' ? parseFloat(shift.amount) : NaN;
  const approxLiters =
    shift.pricingMethod === 'by_amount' && Number.isFinite(rightAmount) && rightAmount > 0 && Number.isFinite(rateValue) && rateValue > 0
      ? roundQuantity(rightAmount / rateValue)
      : 0;

  return (
    <div className={`space-y-1.5 min-w-[220px] ${hasDup ? 'opacity-60' : ''}`}>
      {/* Status selector */}
      <div className="flex items-center gap-1.5 flex-wrap">
        <select
          value={shift.status}
          onChange={e => onChange('status', e.target.value)}
          disabled={disabled || hasDup}
          className={`flex-1 min-w-[90px] px-2 py-1 text-[10px] font-semibold rounded-lg border-0 outline-none cursor-pointer ${STATUS_CONFIG[shift.status].color}`}
        >
          {Object.entries(STATUS_CONFIG).map(([val, cfg]) => (
            <option key={val} value={val}>{cfg.label}</option>
          ))}
        </select>
        {hasDup && (
          <span className="text-[9px] bg-amber-100 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400 px-1.5 py-0.5 rounded-md font-bold">EXISTS</span>
        )}
      </div>

      {/* Inputs — hidden when status isn't normal */}
      {!isSkipped && !hasDup && (
        <>
          {/* Pricing method toggle */}
          <div className="flex bg-slate-100 dark:bg-slate-800 rounded-lg p-0.5 gap-0.5">
            <button
              type="button"
              onClick={() => onChange('pricingMethod', 'by_quantity')}
              disabled={disabled}
              className={`flex-1 py-0.5 text-[9px] font-bold rounded-md transition-all ${
                shift.pricingMethod === 'by_quantity'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-slate-500 hover:text-slate-700 dark:text-slate-400'
              }`}
            >
              By Qty
            </button>
            <button
              type="button"
              onClick={() => onChange('pricingMethod', 'by_amount')}
              disabled={disabled}
              className={`flex-1 py-0.5 text-[9px] font-bold rounded-md transition-all ${
                shift.pricingMethod === 'by_amount'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'text-slate-500 hover:text-slate-700 dark:text-slate-400'
              }`}
            >
              By ₹
            </button>
          </div>

          {/* Milk type select (locked for single-type customers) */}
          <select
            value={shift.milkType}
            onChange={e => onChange('milkType', e.target.value)}
            disabled={disabled || allowedMilkTypes.length <= 1}
            title={allowedMilkTypes.length <= 1 ? 'Milk type is fixed by the customer profile' : undefined}
            className="w-full px-2 py-1 text-[10px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none text-slate-700 dark:text-slate-300 disabled:opacity-60"
          >
            {allowedMilkTypes.map(t => (
              <option key={t} value={t}>
                {t === 'cow' ? '🐄 Cow' : t === 'buffalo' ? '🐃 Buffalo' : '🥛 Mixed'}
              </option>
            ))}
          </select>

          {/* Quantity + Rate (by_quantity mode) */}
          {shift.pricingMethod === 'by_quantity' && (
            <div className="flex gap-1">
              <div className="flex-1">
                <div className="text-[9px] text-slate-400 mb-0.5 font-semibold">QTY (L)</div>
                <input
                  type="number"
                  step="0.001"
                  min="0"
                  placeholder="0.000"
                  value={shift.quantity}
                  onChange={e => onChange('quantity', e.target.value)}
                  disabled={disabled}
                  className="w-full px-2 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-1 focus:ring-blue-500 text-slate-800 dark:text-slate-100"
                />
              </div>
              <div className="flex-1">
                <div className="text-[9px] text-slate-400 mb-0.5 font-semibold">RATE (₹)</div>
                <input
                  type="number"
                  step="0.50"
                  min="0"
                  placeholder="0"
                  value={shift.rate}
                  onChange={e => onChange('rate', e.target.value)}
                  disabled={disabled}
                  className="w-full px-2 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-1 focus:ring-blue-500 text-slate-800 dark:text-slate-100"
                />
              </div>
            </div>
          )}

          {/* Amount + Rate (by_amount mode): the rupee amount is stored exactly */}
          {shift.pricingMethod === 'by_amount' && (
            <div className="space-y-1">
              <div className="flex gap-1">
                <div className="flex-1">
                  <div className="text-[9px] text-slate-400 mb-0.5 font-semibold">AMOUNT (₹)</div>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="0"
                    value={shift.amount}
                    onChange={e => onChange('amount', e.target.value)}
                    disabled={disabled}
                    className="w-full px-2 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 border border-emerald-200 dark:border-emerald-700 rounded-lg focus:outline-none focus:ring-1 focus:ring-emerald-500 text-slate-800 dark:text-slate-100"
                  />
                </div>
                <div className="flex-1">
                  <div className="text-[9px] text-slate-400 mb-0.5 font-semibold">RATE (₹/L)</div>
                  <input
                    type="number"
                    step="0.50"
                    min="0"
                    placeholder="0"
                    value={shift.rate}
                    onChange={e => onChange('rate', e.target.value)}
                    disabled={disabled}
                    className="w-full px-2 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-1 focus:ring-blue-500 text-slate-800 dark:text-slate-100"
                  />
                </div>
              </div>
              {approxLiters > 0 && (
                <div className="text-[9px] text-slate-400 dark:text-slate-500 text-right">
                  ≈ {formatLiterInput(approxLiters)} L @ ₹{formatLiterInput(rateValue)}/L
                </div>
              )}
            </div>
          )}

          {/* Computed amount preview */}
          {shift.pricingMethod === 'by_quantity' && amountPreview > 0 && (
            <div className="text-[10px] font-bold text-blue-600 dark:text-blue-400 text-right">
              = ₹{amountPreview.toFixed(2)}
            </div>
          )}
        </>
      )}

      {/* Skipped / non-normal status notice */}
      {isSkipped && !hasDup && (
        <div className="text-[10px] text-slate-400 dark:text-slate-500 italic text-center py-1">
          {shift.status === 'skip' ? 'Skipped — no entry saved' : `Not saved (${STATUS_CONFIG[shift.status].label})`}
        </div>
      )}
    </div>
  );
}

// ─── Mobile Card Row ───────────────────────────────────────────────────────────

interface MobileCardProps {
  row: DayRow;
  idx: number;
  onUpdateShift: (idx: number, shift: 'morning' | 'evening', field: keyof ShiftData, value: string) => void;
  onUpdateRow: (idx: number, field: 'remarks' | 'selected', value: any) => void;
  disabled: boolean;
  allowedMilkTypes: CellMilkType[];
}

function MobileCard({ row, idx, onUpdateShift, onUpdateRow, disabled, allowedMilkTypes }: MobileCardProps) {
  const [expanded, setExpanded] = useState(false);
  const morningAmt = computeAmountForShift(row.morning);
  const eveningAmt = computeAmountForShift(row.evening);
  const totalAmt = morningAmt + eveningAmt;

  return (
    <div className={`bg-white dark:bg-slate-900 border rounded-2xl overflow-hidden transition-all ${
      row.selected ? 'border-blue-400 dark:border-blue-600' : 'border-slate-100 dark:border-slate-800'
    }`}>
      {/* Card header */}
      <div
        className="flex items-center gap-3 px-4 py-3 cursor-pointer"
        onClick={() => setExpanded(e => !e)}
      >
        <input
          type="checkbox"
          checked={row.selected}
          onChange={e => { e.stopPropagation(); onUpdateRow(idx, 'selected', e.target.checked); }}
          className="rounded border-slate-300 text-blue-600 w-4 h-4"
          onClick={e => e.stopPropagation()}
        />
        <div className="flex-1">
          <div className="flex items-center gap-2">
            <span className="font-bold text-sm text-slate-800 dark:text-slate-100">
              {row.dayNum} {row.dayName}
            </span>
            {(row.morning.existingId || row.evening.existingId) && (
              <Badge variant="warning" className="text-[9px]">Has Entry</Badge>
            )}
          </div>
          <div className="flex gap-3 mt-0.5">
            <span className="text-[10px] text-slate-500 flex items-center gap-0.5">
              <Sun className="w-3 h-3" />
              {row.morning.status === 'normal' && !row.morning.existingId
                ? (morningAmt > 0 ? <span className="font-bold text-emerald-600">₹{formatMoney(morningAmt)}</span> : <span className="text-slate-400">—</span>)
                : <span className={`text-[9px] font-bold px-1 rounded ${STATUS_CONFIG[row.morning.status].color}`}>{row.morning.existingId ? 'EXISTS' : STATUS_CONFIG[row.morning.status].short}</span>
              }
            </span>
            <span className="text-[10px] text-slate-500 flex items-center gap-0.5">
              <Moon className="w-3 h-3" />
              {row.evening.status === 'normal' && !row.evening.existingId
                ? (eveningAmt > 0 ? <span className="font-bold text-amber-600">₹{formatMoney(eveningAmt)}</span> : <span className="text-slate-400">—</span>)
                : <span className={`text-[9px] font-bold px-1 rounded ${STATUS_CONFIG[row.evening.status].color}`}>{row.evening.existingId ? 'EXISTS' : STATUS_CONFIG[row.evening.status].short}</span>
              }
            </span>
          </div>
        </div>
        <div className="text-right shrink-0">
          {totalAmt > 0 && <div className="text-sm font-black text-slate-800 dark:text-slate-100">₹{formatMoney(totalAmt)}</div>}
          <ChevronDown className={`w-4 h-4 text-slate-400 ml-auto transition-transform ${expanded ? 'rotate-180' : ''}`} />
        </div>
      </div>

      {/* Expanded inputs */}
      {expanded && (
        <div className="px-4 pb-4 space-y-4 border-t border-slate-100 dark:border-slate-800 pt-3">
          {/* Morning */}
          <div>
            <div className="flex items-center gap-2 mb-2">
              <Sun className="w-3.5 h-3.5 text-amber-500" />
              <span className="text-xs font-bold text-slate-700 dark:text-slate-300">Morning</span>
            </div>
            <ShiftCell
              shift={row.morning}
              shiftKey="morning"
              onChange={(field, value) => onUpdateShift(idx, 'morning', field, value)}
              disabled={disabled}
              allowedMilkTypes={allowedMilkTypes}
            />
          </div>

          {/* Evening */}
          <div>
            <div className="flex items-center gap-2 mb-2">
              <Moon className="w-3.5 h-3.5 text-indigo-500" />
              <span className="text-xs font-bold text-slate-700 dark:text-slate-300">Evening</span>
            </div>
            <ShiftCell
              shift={row.evening}
              shiftKey="evening"
              onChange={(field, value) => onUpdateShift(idx, 'evening', field, value)}
              disabled={disabled}
              allowedMilkTypes={allowedMilkTypes}
            />
          </div>

          {/* Remarks */}
          <div>
            <div className="text-[10px] text-slate-400 mb-0.5 font-semibold uppercase tracking-wider">Remarks (optional)</div>
            <input
              type="text"
              placeholder="Notes..."
              value={row.remarks}
              onChange={e => onUpdateRow(idx, 'remarks', e.target.value)}
              disabled={disabled}
              className="w-full px-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500 text-slate-700 dark:text-slate-300"
            />
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function BulkHistoricalEntryPage() {
  const customers = useAppStore(s => s.customers);
  const fetchData  = useAppStore(s => s.fetchData);
  const currentUser = useAppStore(s => s.currentUser);

  // ── Controls state ──────────────────────────────────────────────────────────
  const [custSearch, setCustSearch]     = useState('');
  const [custOpen, setCustOpen]         = useState(false);
  const [selectedCustId, setSelectedCustId] = useState('');
  const [month, setMonth]   = useState(1); // dummy initial value to prevent hydration mismatch
  const [year, setYear]     = useState(2025);
  const [defaultMilkType, setDefaultMilkType] = useState<MilkType>('both');
  const [defaultRate, setDefaultRate]   = useState('');
  const [defaultPricingMethod, setDefaultPricingMethod] = useState<'by_quantity' | 'by_amount'>('by_quantity');
  const [defaultValue, setDefaultValue] = useState('');
  const [applyShift, setApplyShift] = useState<'morning' | 'evening'>('morning');
  // 'Both' milk type — separate cow/buffalo values
  const [defaultCowRate, setDefaultCowRate]         = useState('');
  const [defaultCowValue, setDefaultCowValue]       = useState('');
  const [defaultBuffaloRate, setDefaultBuffaloRate] = useState('');
  const [defaultBuffaloValue, setDefaultBuffaloValue] = useState('');

  // Hydration-safe date initialization
  useEffect(() => {
    const now = new Date();
    setMonth(now.getMonth() === 0 ? 12 : now.getMonth());
    setYear(now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear());
  }, []);

  // ── Table state ─────────────────────────────────────────────────────────────
  const [rows, setRows]                 = useState<DayRow[]>([]);
  /** Live entries for this customer/month: "date|shift|milk_type" → row id. */
  const [existingMap, setExistingMap]   = useState<Record<string, string>>({});
  const [isMonthLoaded, setIsMonthLoaded] = useState(false);
  const [isLoading, setIsLoading]       = useState(false);

  // ── Save state ──────────────────────────────────────────────────────────────
  const [isSaving, setIsSaving]         = useState(false);
  const [saveProgress, setSaveProgress] = useState(0);
  const [showConfirm, setShowConfirm]   = useState<'all' | 'selected' | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting]     = useState(false);

  const selectedCust = customers.find(c => c.id === selectedCustId);

  // ── Filtered customers ──────────────────────────────────────────────────────
  const filteredCustomers = useMemo(() =>
    customers.filter(c =>
      c.name.toLowerCase().includes(custSearch.toLowerCase()) ||
      (c.phone && c.phone.includes(custSearch))
    ), [customers, custSearch]);

  // ── Auto-set defaults from customer ────────────────────────────────────────
  useEffect(() => {
    if (!selectedCust) return;
    if (selectedCust.milkType === 'both') {
      setDefaultMilkType('both');
      setDefaultRate(String(selectedCust.rateCow || selectedCust.rate || ''));
      setDefaultCowRate(String(selectedCust.rateCow || selectedCust.rate || ''));
      setDefaultBuffaloRate(String(selectedCust.rateBuffalo || selectedCust.rate || ''));
    } else {
      setDefaultMilkType(selectedCust.milkType as MilkType);
      setDefaultRate(String(selectedCust.rate || selectedCust.rateCow || ''));
      setDefaultCowRate(String(selectedCust.rateCow || selectedCust.rate || ''));
      setDefaultBuffaloRate(String(selectedCust.rateBuffalo || selectedCust.rate || ''));
    }
    // Reset fill settings with sensible defaults based on pricing method.
    // These match the placeholder values in the UI inputs.
    setDefaultPricingMethod('by_quantity');
    setDefaultValue('2.5');        // Single type: 2.5 L
    setDefaultCowValue('2.5');     // Cow: 2.5 L
    setDefaultBuffaloValue('2.0'); // Buffalo: 2.0 L
    setApplyShift('morning');
    setExistingMap({});
    setIsMonthLoaded(false);
    setRows([]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCustId]);

  // Milk types selectable for a cell on this customer.
  const allowedCellTypes: CellMilkType[] =
    selectedCust?.milkType === 'both'
      ? ['cow', 'buffalo', 'mixed']
      : selectedCust?.milkType === 'buffalo'
        ? ['buffalo']
        : selectedCust?.milkType === 'mixed'
          ? ['mixed']
          : ['cow'];

  // ── Update a single shift field ─────────────────────────────────────────────
  const updateShift = useCallback((
    dayIdx: number,
    shiftKey: 'morning' | 'evening',
    field: keyof ShiftData,
    value: string,
  ) => {
    setRows(prev => {
      const next = [...prev];
      const row = { ...next[dayIdx] };
      const shiftData = { ...row[shiftKey] as ShiftData };
      (shiftData as any)[field] = value;

      // Editing a cell means the user wants it saved — tick the row for them.
      row.selected = true;

      // Changing milk type re-resolves the rate for that type and re-checks
      // whether an entry already exists for (date, shift, new milk type).
      if (field === 'milkType') {
        const nextType = value as CellMilkType;
        shiftData.milkType = nextType;
        shiftData.rate = customerRateForMilkType(selectedCust, nextType);
        shiftData.existingId = existingMap[existingKey(row.date, shiftData.shift, nextType)] ?? null;
        shiftData.quantity = '';
        shiftData.amount = '';
      }

      // Switching pricing method clears the value fields but keeps the rate so
      // the shopkeeper never loses the customer's rate when toggling L/₹.
      if (field === 'pricingMethod') {
        shiftData.quantity = '';
        shiftData.amount = '';
        if (!(parseFloat(shiftData.rate) > 0)) {
          shiftData.rate = customerRateForMilkType(selectedCust, shiftData.milkType);
        }
      }

      (row as any)[shiftKey] = shiftData;
      next[dayIdx] = row;
      return next;
    });
  }, [existingMap, selectedCust]);

  // ── Update a row-level field ────────────────────────────────────────────────
  const updateRow = useCallback((dayIdx: number, field: 'remarks' | 'selected', value: any) => {
    setRows(prev => {
      const next = [...prev];
      next[dayIdx] = { ...next[dayIdx], [field]: value };
      return next;
    });
  }, []);

  // ── Toggle all selected ─────────────────────────────────────────────────────
  const toggleAllSelected = () => {
    const allSel = rows.length > 0 && rows.every(r => r.selected);
    setRows(prev => prev.map(r => ({ ...r, selected: !allSel })));
  };

  // ── Apply defaults to selected rows ──────────────────────────────────────────
  const applyDefaultsToAll = () => {
    const selectedRows = rows.filter(r => r.selected);
    if (selectedRows.length === 0) {
      toast.error('Select at least one row using the checkboxes first.');
      return;
    }

    const both = defaultMilkType === 'both';
    const singleType = (both ? 'cow' : defaultMilkType) as CellMilkType;

    // For "both" customers: cow goes to the Morning cell, buffalo to Evening.
    // For single-type customers: fill only the chosen target shift.
    const targetsForRow = (row: DayRow): Array<{ key: 'morning' | 'evening'; type: CellMilkType; value: string; rate: string }> =>
      both
        ? [
            { key: 'morning', type: 'cow', value: defaultCowValue, rate: defaultCowRate },
            { key: 'evening', type: 'buffalo', value: defaultBuffaloValue, rate: defaultBuffaloRate },
          ]
        : [
            {
              key: applyShift,
              type: singleType,
              value: defaultValue,
              rate: defaultRate,
            },
          ];

    let filledCount = 0;
    let blockedCount = 0;
    for (const row of selectedRows) {
      for (const t of targetsForRow(row)) {
        const s = row[t.key];
        if (s.status !== 'normal' || s.existingId) continue;
        if (existingMap[existingKey(row.date, s.shift, t.type)]) {
          blockedCount++;
          continue;
        }
        filledCount++;
      }
    }

    setRows(prev => prev.map(row => {
      if (!row.selected) return row;
      const updatedRow = { ...row };
      for (const t of targetsForRow(row)) {
        const s = row[t.key];
        if (s.status !== 'normal' || s.existingId) continue;
        const collisionId = existingMap[existingKey(row.date, s.shift, t.type)] ?? null;
        if (collisionId) {
          // A saved entry exists for this date/shift/milk type — mark it so the
          // user sees it will be skipped instead of silently overwriting it.
          updatedRow[t.key] = { ...s, milkType: t.type, rate: t.rate, existingId: collisionId };
          continue;
        }
        updatedRow[t.key] = {
          ...s,
          milkType: t.type,
          pricingMethod: defaultPricingMethod,
          rate: t.rate,
          quantity: defaultPricingMethod === 'by_quantity' ? t.value : '',
          amount: defaultPricingMethod === 'by_amount' ? t.value : '',
          existingId: null,
        };
      }
      return updatedRow;
    }));

    if (filledCount === 0) {
      toast.info(
        blockedCount > 0
          ? 'Nothing filled: those cells already have saved entries (marked EXISTS).'
          : 'Nothing filled: no selected rows with Normal status were available.'
      );
      return;
    }
    const cellWord = filledCount === 1 ? 'entry' : 'entries';
    const skippedNote = blockedCount > 0 ? ` ${blockedCount} already existed and were skipped.` : '';
    toast.success(`Filled ${filledCount} ${cellWord} across ${selectedRows.length} selected row${selectedRows.length === 1 ? '' : 's'}.${skippedNote}`);
  };

  // ── Load month: generate rows + check existing ──────────────────────────────
  const loadMonth = async () => {
    if (!selectedCustId) { toast.error('Please select a customer first.'); return; }
    if (!currentUser) { toast.error('Please sign in again.'); return; }
    if (!selectedCust) { toast.error('Customer not found. Please refresh.'); return; }
    setIsLoading(true);
    try {
      const daysInMonth = getDaysInMonth(year, month);
      const startDate = makeDateStr(year, month, 1);
      const endDate   = makeDateStr(year, month, daysInMonth);

      // Fetch live (non-deleted) entries for this user's customer + month
      const supabase = createClient();
      const { data: existing, error } = await supabase
        .from('milk_entries')
        .select('id, date, shift, milk_type')
        .eq('user_id', currentUser.id)
        .eq('customer_id', selectedCustId)
        .gte('date', startDate)
        .lte('date', endDate)
        .is('deleted_at', null);

      if (error) {
        console.error('Load month existing entries failed:', error.message);
        throw new Error('Could not load existing entries. Please try again.');
      }

      const map: Record<string, string> = {};
      (existing ?? []).forEach(e => {
        map[existingKey(e.date, e.shift, e.milk_type)] = e.id;
      });
      setExistingMap(map);

      const both = defaultMilkType === 'both';
      const singleType = (both ? 'cow' : defaultMilkType) as CellMilkType;
      const morningType: CellMilkType = both ? 'cow' : singleType;
      const eveningType: CellMilkType = both ? 'buffalo' : singleType;
      const morningRate = both ? defaultCowRate : defaultRate;
      const eveningRate = both ? defaultBuffaloRate : defaultRate;

      // Generate one row per day; each cell saves under its own shift.
      const newRows: DayRow[] = [];
      for (let day = 1; day <= daysInMonth; day++) {
        const dateStr   = makeDateStr(year, month, day);
        const dayOfWeek = new Date(dateStr + 'T00:00:00').getDay(); // 0=Sun, local-safe parse
        newRows.push({
          date: dateStr,
          dayNum: day,
          dayName: DAY_NAMES[dayOfWeek],
          morning: makeDefaultShift(
            'morning',
            morningType,
            morningRate,
            map[existingKey(dateStr, 'morning', morningType)] ?? null,
          ),
          evening: makeDefaultShift(
            'evening',
            eveningType,
            eveningRate,
            map[existingKey(dateStr, 'evening', eveningType)] ?? null,
          ),
          remarks: '',
          selected: false,
        });
      }

      setRows(newRows);
      setIsMonthLoaded(true);

      const dupCount = Object.keys(map).length;
      if (dupCount > 0) {
        toast.warning(`${dupCount} existing entr${dupCount === 1 ? 'y' : 'ies'} found — highlighted as EXISTS. They will be skipped.`);
      } else {
        toast.success(`Loaded ${daysInMonth} days for ${MONTH_NAMES[month - 1]} ${year}.`);
      }
    } catch (err: any) {
      toast.error(err.message || 'Failed to load month data.');
    } finally {
      setIsLoading(false);
    }
  };

  // ── Build DB payload for a single shift ─────────────────────────────────────
  // Returns null for cells that should NOT be written: unselected rows, existing
  // cells, non-normal statuses, missing amount/qty, or a missing/invalid rate.
  // (Never writes placeholder 0 L rows; never fakes a rate when rate is 0.)
  const buildPayload = (
    row: DayRow,
    shiftKey: 'morning' | 'evening',
    force = false,
  ): BulkMilkRecord | null => {
    if (!currentUser || !selectedCust) return null;
    const s = row[shiftKey] as ShiftData;
    if (s.existingId || s.status !== 'normal') return null;
    if (!force && !row.selected) return null;

    const milkType: CellMilkType = s.milkType;
    const rate = parseFloat(s.rate);
    if (!Number.isFinite(rate) || rate <= 0) return null;

    if (s.pricingMethod === 'by_quantity') {
      const rawQty = parseFloat(s.quantity);
      if (!Number.isFinite(rawQty) || rawQty <= 0) return null;
      const p = computeMilkPricing('liters', rawQty, rate);
      if (p.error) return null;
      return {
        customer_id: selectedCustId,
        user_id: currentUser.id,
        date: row.date,
        shift: s.shift,
        quantity: p.liters,
        rate_applied: p.rate,
        milk_type: milkType,
        pricing_method: 'quantity',
      };
    }

    // by_amount: the rupee amount is authoritative; liters are derived.
    const rawAmt = parseFloat(s.amount);
    if (!Number.isFinite(rawAmt) || rawAmt <= 0) return null;
    const p = computeMilkPricing('rupees', rawAmt, rate);
    if (p.error) return null;
    return {
      customer_id: selectedCustId,
      user_id: currentUser.id,
      date: row.date,
      shift: s.shift,
      quantity: p.liters,
      rate_applied: p.rate,
      milk_type: milkType,
      pricing_method: 'amount',
      entered_amount: p.amount,
    };
  };

  // ── Count saveable entries ──────────────────────────────────────────────────
  const countSaveable = (rowList: DayRow[], force = false) => {
    let n = 0;
    for (const row of rowList) {
      if (buildPayload(row, 'morning', force)) n++;
      if (buildPayload(row, 'evening', force)) n++;
    }
    return n;
  };

  // ── Perform save ────────────────────────────────────────────────────────────
  const performSave = async (rowList: DayRow[], force = false) => {
    if (!currentUser || !selectedCust) {
      toast.error('Authentication error. Please refresh.'); return;
    }

    const records = rowList.flatMap(row => {
      const m = buildPayload(row, 'morning', force);
      const e = buildPayload(row, 'evening', force);
      return [m, e].filter(Boolean) as BulkMilkRecord[];
    });

    if (records.length === 0) {
      toast.info('No valid entries to save. Enter quantity/amount (and a rate above ₹0) on Normal-status rows first.');
      setShowConfirm(null); return;
    }

    setIsSaving(true);
    setSaveProgress(10);
    setShowConfirm(null);

    try {
      const supabase = createClient();
      const toInsert = (list: BulkMilkRecord[]) =>
        list.map(r => {
          if (!bulkEnteredAmountColumnAvailable || r.entered_amount == null) {
            const { entered_amount: _drop, ...rest } = r;
            return rest;
          }
          return r;
        });

      setSaveProgress(30);
      let { data: inserted, error } = await supabase
        .from('milk_entries')
        .insert(toInsert(records))
        .select('id, date, shift, milk_type');

      let columnMissing = false;
      if (error && bulkEnteredAmountColumnAvailable && isMissingEnteredAmountColumn(error)) {
        // DB migration not applied yet → retry without entered_amount.
        bulkEnteredAmountColumnAvailable = false;
        columnMissing = true;
        const retry = await supabase
          .from('milk_entries')
          .insert(toInsert(records))
          .select('id, date, shift, milk_type');
        inserted = retry.data;
        error = retry.error;
      }
      if (error) {
        console.error('Bulk milk insert failed:', error.message);
        throw new Error(`Could not save entries: ${error.message}`);
      }
      setSaveProgress(70);

      // Mark only the saved cells as existing; every other unsaved edit stays put.
      const savedByKey = new Map<string, string>();
      (inserted ?? []).forEach((r: any) => {
        savedByKey.set(existingKey(r.date, r.shift, r.milk_type), r.id);
      });
      setExistingMap(prev => {
        const next = { ...prev };
        savedByKey.forEach((id, key) => { next[key] = id; });
        return next;
      });
      setRows(prev => prev.map(row => {
        const updateCell = (cell: ShiftData): ShiftData => {
          const id = savedByKey.get(existingKey(row.date, cell.shift, cell.milkType));
          return id ? { ...cell, existingId: id } : cell;
        };
        return { ...row, morning: updateCell(row.morning), evening: updateCell(row.evening) };
      }));

      // Refresh global store so dashboard / reports / billing update
      try {
        await fetchData();
      } catch (refreshErr) {
        console.error('Store refresh after bulk save failed:', refreshErr);
      }
      setSaveProgress(100);

      const savedCount = inserted?.length ?? 0;
      toast.success(`✓ Saved ${savedCount} entr${savedCount === 1 ? 'y' : 'ies'} for ${selectedCust.name} — ${MONTH_NAMES[month - 1]} ${year}`);
      const hadAmountRows = records.some(r => r.pricing_method === 'amount');
      if (hadAmountRows && (columnMissing || !bulkEnteredAmountColumnAvailable)) {
        toast.warning(
          'Fixed ₹ amounts were saved as approximate liters × rate because the database update for exact rupee amounts has not been applied yet.',
          { duration: 8000 }
        );
      }
    } catch (err: any) {
      toast.error(err.message || 'Failed to save. Please try again.');
    } finally {
      setIsSaving(false);
      setSaveProgress(0);
    }
  };

  const handleSaveAll = () => {
    if (countSaveable(rows) === 0) {
      toast.info('No valid entries to save. Tick rows (or edit a cell) and fill quantity/amount first.'); return;
    }
    setShowConfirm('all');
  };

  const handleSaveSelected = () => {
    const sel = rows.filter(r => r.selected);
    if (sel.length === 0) { toast.error('Select at least one row using the checkboxes.'); return; }
    if (countSaveable(sel) === 0) {
      toast.info('Selected rows have no valid entries. Fill quantity/amount fields.'); return;
    }
    setShowConfirm('selected');
  };

  const handleSaveRow = (idx: number) => {
    if (countSaveable([rows[idx]], true) === 0) {
      toast.info('No valid entry in this row. Add quantity/amount and a rate first.'); return;
    }
    performSave([rows[idx]], true);
  };

  const confirmSave = () => {
    if (showConfirm === 'all')      performSave(rows);
    if (showConfirm === 'selected') performSave(rows.filter(r => r.selected));
  };

  const getSelectedExistingIds = (): string[] => {
    const ids: string[] = [];
    rows.forEach(r => {
      if (r.selected) {
        if (r.morning.existingId) ids.push(r.morning.existingId);
        if (r.evening.existingId) ids.push(r.evening.existingId);
      }
    });
    return ids;
  };

  const handleDeletes = async () => {
    const ids = getSelectedExistingIds();
    if (ids.length === 0) {
      toast.info('No existing saved entries found in the selected rows.');
      return;
    }
    if (!currentUser) { toast.error('Please sign in again.'); return; }

    setIsDeleting(true);
    setShowDeleteConfirm(false);

    try {
      const supabase = createClient();

      // 1. Verify whether any entries belong to a finalized bill
      const { data: lineItems, error: lineErr } = await supabase
        .from('bill_line_items')
        .select('bill_id')
        .in('milk_entry_id', ids);

      if (lineErr) {
        console.error('Delete line-item lookup failed:', lineErr.message);
        throw new Error('Could not check linked bills. Please try again.');
      }

      if (lineItems && lineItems.length > 0) {
        const billIds = Array.from(new Set(lineItems.map(item => item.bill_id)));
        const { data: bills, error: billsErr } = await supabase
          .from('bills')
          .select('status, bill_number')
          .in('id', billIds)
          .is('deleted_at', null);

        if (billsErr) {
          console.error('Delete bill lookup failed:', billsErr.message);
          throw new Error('Could not check linked bills. Please try again.');
        }

        const finalizedStatuses = ['sent', 'paid', 'partially_paid', 'overdue'];
        const finalizedBill = bills?.find(b => finalizedStatuses.includes(b.status));

        if (finalizedBill) {
          throw new Error(`Cannot delete: Some selected entries belong to a finalized bill (${finalizedBill.bill_number}). Finalized bills must be reopened or cancelled first.`);
        }

        // 2. Unlink draft bill line items, then recalculate affected draft bills
        const { error: unlinkErr } = await supabase
          .from('bill_line_items')
          .delete()
          .in('milk_entry_id', ids);

        if (unlinkErr) {
          console.error('Delete bill line items failed:', unlinkErr.message);
          throw new Error('Could not unlink entries from draft bills. Please try again.');
        }

        for (const billId of billIds) {
          const { data: remaining, error: remErr } = await supabase
            .from('bill_line_items')
            .select('quantity, amount')
            .eq('bill_id', billId);
          if (remErr) {
            console.error('Recalculate bill line items failed:', remErr.message);
            throw new Error('Entries were removed from the draft bill, but its totals could not be recalculated. Please check the Billing page.');
          }
          const newQty = roundQuantity((remaining ?? []).reduce((sum, item) => sum + Number(item.quantity || 0), 0));
          const newAmt = roundRupees((remaining ?? []).reduce((sum, item) => sum + Number(item.amount || 0), 0));

          const { data: billRow, error: billReadErr } = await supabase
            .from('bills')
            .select('balance_forward')
            .eq('id', billId)
            .single();
          if (billReadErr) {
            console.error('Read draft bill for recalculation failed:', billReadErr.message);
            throw new Error('Entries were removed from the draft bill, but its totals could not be recalculated. Please check the Billing page.');
          }
          const balanceForward = roundRupees(Number(billRow?.balance_forward || 0));

          const { error: billUpdErr } = await supabase
            .from('bills')
            .update({
              total_quantity: newQty,
              total_amount: newAmt,
              net_payable: roundRupees(newAmt + balanceForward),
            })
            .eq('id', billId);
          if (billUpdErr) {
            console.error('Update draft bill totals failed:', billUpdErr.message);
            throw new Error('Entries were removed from the draft bill, but its totals could not be recalculated. Please check the Billing page.');
          }
        }
      }

      // 3. Perform the batch deletion (scoped to the signed-in user)
      const { error: delErr } = await supabase
        .from('milk_entries')
        .delete()
        .in('id', ids)
        .eq('user_id', currentUser.id);

      if (delErr) {
        console.error('Delete milk entries failed:', delErr.message);
        throw new Error('Could not delete the selected entries. Please try again.');
      }

      // Update the grid in place so any other unsaved edits are preserved.
      const deletedSet = new Set(ids);
      setExistingMap(prev => {
        const next = { ...prev };
        for (const [key, value] of Object.entries(next)) {
          if (deletedSet.has(value)) delete next[key];
        }
        return next;
      });
      setRows(prev => prev.map(row => {
        if (!row.selected) return row;
        const clearCell = (cell: ShiftData): ShiftData =>
          cell.existingId && deletedSet.has(cell.existingId)
            ? { ...cell, existingId: null, quantity: '', amount: '', status: 'normal' as EntryStatus }
            : cell;
        return { ...row, selected: false, morning: clearCell(row.morning), evening: clearCell(row.evening) };
      }));

      try {
        await fetchData();
      } catch (refreshErr) {
        console.error('Store refresh after bulk delete failed:', refreshErr);
      }
      toast.success(`Deleted ${ids.length} entr${ids.length === 1 ? 'y' : 'ies'}. Balances and draft bills were recalculated.`);
    } catch (err: any) {
      toast.error(err.message || 'Failed to delete entries.');
    } finally {
      setIsDeleting(false);
    }
  };

  // ── Computed stats ──────────────────────────────────────────────────────────
  const stats = useMemo(() => {
    let morningTotal = 0, eveningTotal = 0, filledDays = 0, dupCount = 0;
    for (const row of rows) {
      const m = computeAmountForShift(row.morning);
      const e = computeAmountForShift(row.evening);
      morningTotal += m;
      eveningTotal += e;
      if (m > 0 || e > 0) filledDays++;
      if (row.morning.existingId) dupCount++;
      if (row.evening.existingId) dupCount++;
    }
    return { morningTotal, eveningTotal, filledDays, dupCount };
  }, [rows]);

  const selectedCount    = rows.filter(r => r.selected).length;
  const saveableTotal    = countSaveable(rows);
  const saveableSelected = countSaveable(rows.filter(r => r.selected));

  // ── Year options ────────────────────────────────────────────────────────────
  const yearOptions = useMemo(() => {
    const currentYear = new Date().getFullYear();
    const opts: number[] = [];
    for (let y = currentYear - 4; y <= currentYear; y++) opts.push(y);
    return opts;
  }, []);

  // ─── Render ────────────────────────────────────────────────────────────────

  return (
    <DashboardLayoutShell title="Bulk Historical Entry">
      <div className="space-y-5">

        {/* Sub-navigation tabs */}
        <MilkEntrySubNav />

        {/* ── Controls card ──────────────────────────────────────────────── */}
        <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-2xl p-4 space-y-4">
          <h3 className="font-bold text-sm text-slate-800 dark:text-slate-100 flex items-center gap-2">
            <Calendar className="w-4 h-4 text-blue-500" />
            Select Customer & Month
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">

            {/* Customer searchable dropdown */}
            <div className="relative lg:col-span-2" id="customer-dropdown">
              <label className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Customer</label>
              <div
                role="button"
                tabIndex={0}
                className="mt-1 flex items-center justify-between px-3 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl cursor-pointer text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                onClick={() => setCustOpen(o => !o)}
                onKeyDown={e => e.key === 'Enter' && setCustOpen(o => !o)}
              >
                <span className={selectedCust ? 'text-slate-800 dark:text-slate-100 font-medium truncate' : 'text-slate-400 dark:text-slate-500'}>
                  {selectedCust
                    ? `${selectedCust.name}${selectedCust.phone ? ` · ${selectedCust.phone}` : ''}`
                    : 'Search & select a customer…'}
                </span>
                <ChevronDown className={`w-4 h-4 text-slate-400 shrink-0 ml-2 transition-transform ${custOpen ? 'rotate-180' : ''}`} />
              </div>

              {custOpen && (
                <div className="absolute z-30 top-full left-0 w-full mt-1 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl overflow-hidden">
                  <div className="p-2 border-b border-slate-100 dark:border-slate-700">
                    <div className="flex items-center gap-2 px-2 py-1.5 bg-slate-50 dark:bg-slate-700 rounded-lg">
                      <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <input
                        autoFocus
                        placeholder="Name or phone…"
                        value={custSearch}
                        onChange={e => setCustSearch(e.target.value)}
                        className="flex-1 bg-transparent text-xs text-slate-800 dark:text-slate-100 outline-none"
                      />
                      {custSearch && (
                        <button onClick={() => setCustSearch('')}>
                          <X className="w-3 h-3 text-slate-400" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="max-h-52 overflow-y-auto">
                    {filteredCustomers.length === 0 ? (
                      <div className="px-4 py-4 text-center text-xs text-slate-400">No customers found</div>
                    ) : filteredCustomers.map(c => (
                      <button
                        key={c.id}
                        onClick={() => {
                          setSelectedCustId(c.id);
                          setCustOpen(false);
                          setCustSearch('');
                        }}
                        className={`w-full text-left px-4 py-2.5 text-xs hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors ${
                          c.id === selectedCustId
                            ? 'bg-blue-50 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300 font-semibold'
                            : 'text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <div className="font-semibold">{c.name}</div>
                        <div className="text-slate-400 dark:text-slate-500 mt-0.5 text-[10px]">
                          {c.phone} · {c.milkType === 'both' ? `Cow ₹${c.rateCow}/L · Buffalo ₹${c.rateBuffalo}/L` : `${c.milkType} · ₹${c.rate}/L`}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Month selector */}
            <div>
              <label className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Month</label>
              <select
                value={month}
                onChange={e => { setMonth(Number(e.target.value)); setIsMonthLoaded(false); }}
                className="mt-1 w-full px-3 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {MONTH_NAMES.map((m, i) => (
                  <option key={i} value={i + 1}>{m}</option>
                ))}
              </select>
            </div>

            {/* Year selector */}
            <div>
              <label className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Year</label>
              <select
                value={year}
                onChange={e => { setYear(Number(e.target.value)); setIsMonthLoaded(false); }}
                className="mt-1 w-full px-3 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {yearOptions.map(y => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Defaults row */}
          <div className="flex flex-wrap items-end gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
            <div>
              <label className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Default Milk Type</label>
              <select
                value={defaultMilkType}
                onChange={e => {
                  const next = e.target.value as MilkType;
                  setDefaultMilkType(next);
                  if (next === 'cow') setDefaultRate(customerRateForMilkType(selectedCust, 'cow'));
                  else if (next === 'buffalo') setDefaultRate(customerRateForMilkType(selectedCust, 'buffalo'));
                  else if (next === 'mixed') setDefaultRate(String(selectedCust?.rate || ''));
                }}
                disabled={!selectedCust}
                className="mt-1 block px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-800 dark:text-slate-100 focus:outline-none disabled:opacity-60"
              >
                {selectedCust?.milkType === 'both' ? (
                  <>
                    <option value="both">🥛 Both (Cow & Buffalo)</option>
                    <option value="cow">🐄 Cow</option>
                    <option value="buffalo">🐃 Buffalo</option>
                    <option value="mixed">🥛 Mixed</option>
                  </>
                ) : (
                  <option value={defaultMilkType === 'both' ? 'cow' : defaultMilkType}>
                    {defaultMilkType === 'buffalo' ? '🐃 Buffalo' : defaultMilkType === 'mixed' ? '🥛 Mixed' : '🐄 Cow'}
                  </option>
                )}
              </select>
            </div>
            
            {/* ── Conditional inputs: 'both' gets split cow+buffalo panels, others get single input ── */}
            {defaultMilkType === 'both' ? (
              <div className="flex flex-wrap gap-4 items-end p-4 bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 rounded-xl">
                {/* Cow panel */}
                <div className="space-y-2 flex-1 min-w-[140px]">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-lg">🐄</span>
                    <span className="text-sm font-bold text-blue-600 dark:text-blue-400">Cow Milk</span>
                  </div>
                  {defaultPricingMethod === 'by_quantity' && (
                    <div>
                      <label className="text-xs font-semibold text-slate-600 dark:text-slate-400 block mb-1">Rate (₹/L)</label>
                      <input type="number" step="0.50" min="0" value={defaultCowRate}
                        onChange={e => setDefaultCowRate(e.target.value)} placeholder="60"
                        className="block w-full px-3 py-2 bg-white dark:bg-slate-800 border border-blue-200 dark:border-blue-800 rounded-lg text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500" />
                    </div>
                  )}
                  <div>
                    <label className="text-xs font-semibold text-slate-600 dark:text-slate-400 block mb-1">
                      {defaultPricingMethod === 'by_quantity' ? 'Quantity (L)' : 'Amount (₹)'}
                    </label>
                    <input type="number" step={defaultPricingMethod === 'by_quantity' ? '0.001' : '0.01'} min="0"
                      value={defaultCowValue} onChange={e => setDefaultCowValue(e.target.value)}
                      placeholder={defaultPricingMethod === 'by_quantity' ? '2.5' : '150'}
                      className="block w-full px-3 py-2 bg-white dark:bg-slate-800 border border-blue-200 dark:border-blue-800 rounded-lg text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  </div>
                  {defaultPricingMethod === 'by_quantity' && defaultCowValue && defaultCowRate && (
                    <div className="text-sm font-bold text-blue-600 dark:text-blue-400">
                      = ₹{formatMoney(roundRupees((parseFloat(defaultCowValue) || 0) * (parseFloat(defaultCowRate) || 0)))}
                    </div>
                  )}
                </div>

                <div className="w-px h-16 bg-slate-200 dark:bg-slate-700 self-center hidden sm:block" />

                {/* Buffalo panel */}
                <div className="space-y-2 flex-1 min-w-[140px]">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-lg">🐃</span>
                    <span className="text-sm font-bold text-amber-600 dark:text-amber-400">Buffalo Milk</span>
                  </div>
                  {defaultPricingMethod === 'by_quantity' && (
                    <div>
                      <label className="text-xs font-semibold text-slate-600 dark:text-slate-400 block mb-1">Rate (₹/L)</label>
                      <input type="number" step="0.50" min="0" value={defaultBuffaloRate}
                        onChange={e => setDefaultBuffaloRate(e.target.value)} placeholder="70"
                        className="block w-full px-3 py-2 bg-white dark:bg-slate-800 border border-amber-200 dark:border-amber-800 rounded-lg text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500" />
                    </div>
                  )}
                  <div>
                    <label className="text-xs font-semibold text-slate-600 dark:text-slate-400 block mb-1">
                      {defaultPricingMethod === 'by_quantity' ? 'Quantity (L)' : 'Amount (₹)'}
                    </label>
                    <input type="number" step={defaultPricingMethod === 'by_quantity' ? '0.001' : '0.01'} min="0"
                      value={defaultBuffaloValue} onChange={e => setDefaultBuffaloValue(e.target.value)}
                      placeholder={defaultPricingMethod === 'by_quantity' ? '2.0' : '140'}
                      className="block w-full px-3 py-2 bg-white dark:bg-slate-800 border border-amber-200 dark:border-amber-800 rounded-lg text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500" />
                  </div>
                  {defaultPricingMethod === 'by_quantity' && defaultBuffaloValue && defaultBuffaloRate && (
                    <div className="text-sm font-bold text-amber-600 dark:text-amber-400">
                      = ₹{formatMoney(roundRupees((parseFloat(defaultBuffaloValue) || 0) * (parseFloat(defaultBuffaloRate) || 0)))}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              /* ── Single milk type: Rate + Qty/Amount ── */
              <>
                {defaultPricingMethod === 'by_quantity' && (
                  <div className="space-y-2">
                    <label className="text-xs font-semibold text-slate-600 dark:text-slate-400 block">Default Rate (₹/L)</label>
                    <input type="number" step="0.50" min="0" value={defaultRate}
                      onChange={e => setDefaultRate(e.target.value)} placeholder="60"
                      className="mt-1 block w-full max-w-xs px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500" />
                  </div>
                )}
                <div className="space-y-2">
                  <label className="text-xs font-semibold text-slate-600 dark:text-slate-400 block">
                    {defaultPricingMethod === 'by_quantity' ? 'Quantity (L)' : 'Amount (₹)'}
                  </label>
                  <input type="number" step={defaultPricingMethod === 'by_quantity' ? '0.001' : '0.01'} min="0"
                    value={defaultValue} onChange={e => setDefaultValue(e.target.value)}
                    placeholder={defaultPricingMethod === 'by_quantity' ? '2.5' : '150'}
                    className="mt-1 block w-full max-w-xs px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500" />
                </div>
              </>
            )}

            <div className="space-y-2">
              <label className="text-xs font-semibold text-slate-600 dark:text-slate-400 block">Fill Mode</label>
              <select
                value={defaultPricingMethod}
                onChange={e => {
                  const nextMode = e.target.value as 'by_quantity' | 'by_amount';
                  setDefaultPricingMethod(nextMode);
                  if (nextMode === 'by_quantity') {
                    setDefaultValue('2.5');
                    setDefaultCowValue('2.5');
                    setDefaultBuffaloValue('2.0');
                  } else {
                    setDefaultValue('150');
                    setDefaultCowValue('150');
                    setDefaultBuffaloValue('140');
                  }
                }}
                className="mt-1 block w-full max-w-xs px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="by_quantity">By Quantity (Liters)</option>
                <option value="by_amount">By Amount (Rupees)</option>
              </select>
            </div>

            {/* Target Shift select dropdown */}
            <div className="space-y-2">
              <label className="text-xs font-semibold text-slate-600 dark:text-slate-400 block">Target Shift</label>
              <select
                value={applyShift}
                onChange={e => setApplyShift(e.target.value as any)}
                disabled={defaultMilkType === 'both'}
                title={defaultMilkType === 'both' ? 'Both mode fills Cow → Morning and Buffalo → Evening' : undefined}
                className="mt-1 block w-full max-w-xs px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-60"
              >
                <option value="morning">☀️ Morning {defaultMilkType === 'both' ? '(Cow)' : 'Only'}</option>
                <option value="evening">🌙 Evening {defaultMilkType === 'both' ? '(Buffalo)' : 'Only'}</option>
              </select>
            </div>

            <div className="flex flex-col sm:flex-row gap-3 w-full">
              <Button
                variant="outline"
                onClick={applyDefaultsToAll}
                disabled={!isMonthLoaded || isSaving}
                className="flex-1 py-3 px-4 rounded-xl font-semibold text-sm border border-blue-250 dark:border-blue-900/50 bg-blue-50/50 hover:bg-blue-100 dark:bg-blue-950/20 text-blue-650 dark:text-blue-400 min-h-[48px]"
              >
                Fill Selected Rows
              </Button>

              <Button
                variant="primary"
                onClick={loadMonth}
                disabled={isLoading || !selectedCustId}
                id="load-month-btn"
                className="flex-1 py-3 px-4 rounded-xl gap-2 flex items-center justify-center font-semibold text-sm min-h-[48px]"
              >
                {isLoading
                  ? <><Loader2 className="w-4 h-4 animate-spin" /> Loading…</>
                  : <><Calendar className="w-4 h-4" /> {isMonthLoaded ? 'Reload' : `Load`} {MONTH_NAMES[month - 1]} {year}</>
                }
              </Button>
            </div>
          </div>
        </div>

        {/* ── Intro banner (pre-load) ─────────────────────────────────── */}
        {!isMonthLoaded && (
          <div className="flex items-start gap-3 p-4 bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-800/50 rounded-2xl text-sm text-blue-700 dark:text-blue-300">
            <Info className="w-5 h-5 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold text-blue-800 dark:text-blue-200">How to use Bulk Historical Entry</p>
              <ol className="text-xs space-y-0.5 text-blue-600 dark:text-blue-400 list-decimal list-inside">
                <li>Select a customer, month and year above.</li>
                <li>Click <strong>Load Month</strong> to generate the full-month grid.</li>
                <li>Fill in cow / buffalo quantities or amounts day by day.</li>
                <li>Use <strong>Save Entire Month</strong> or save individual rows.</li>
              </ol>
              <p className="text-[10px] text-blue-500 dark:text-blue-500 pt-1">
                All entries are saved to the existing milk_entries table — identical to daily entries. Reports, billing, and customer history update automatically.
              </p>
            </div>
          </div>
        )}

        {/* ── Summary stats ────────────────────────────────────────────── */}
        {isMonthLoaded && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[
              { label: 'Days Filled',    value: stats.filledDays,             sub: `of ${rows.length}`,   color: 'text-blue-600 dark:text-blue-400'    },
              { label: 'Morning Total',  value: `₹${formatMoney(stats.morningTotal)}`, sub: 'this month',   color: 'text-amber-600 dark:text-amber-400'  },
              { label: 'Evening Total',  value: `₹${formatMoney(stats.eveningTotal)}`, sub: 'this month',   color: 'text-indigo-600 dark:text-indigo-400' },
              { label: 'Grand Total',    value: `₹${formatMoney(roundRupees(stats.morningTotal + stats.eveningTotal))}`, sub: 'morning + evening', color: 'text-emerald-600 dark:text-emerald-400' },
            ].map(s => (
              <div key={s.label} className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-2xl p-4 text-center">
                <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">{s.label}</p>
                <p className={`text-2xl font-black mt-1 ${s.color}`}>{s.value}</p>
                <p className="text-xs text-slate-400 mt-1">{s.sub}</p>
              </div>
            ))}
          </div>
        )}

        {/* ── Desktop table ─────────────────────────────────────────────── */}
        {isMonthLoaded && (
          <>
            <div className="hidden lg:block bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-2xl overflow-hidden">
              {/* Table header */}
              <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-100 dark:border-slate-800">
                <div className="flex items-center gap-3">
                  <input
                    type="checkbox"
                    checked={rows.length > 0 && rows.every(r => r.selected)}
                    onChange={toggleAllSelected}
                    className="w-4 h-4 rounded border-slate-300 text-blue-600"
                  />
                  <div>
                    <h3 className="font-bold text-sm text-slate-800 dark:text-slate-100">
                      {MONTH_NAMES[month - 1]} {year} — {selectedCust?.name}
                    </h3>
                    <p className="text-[10px] text-slate-400 mt-0.5">
                      {saveableTotal} new entr{saveableTotal === 1 ? 'y' : 'ies'} ready to save
                      {stats.dupCount > 0 && ` · ${stats.dupCount} existing (EXISTS) will be skipped`}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    onClick={loadMonth}
                    disabled={isLoading}
                    className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                    Refresh
                  </button>
                  <div className="flex items-center gap-2 text-[10px] text-slate-400">
                    <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-amber-200 dark:bg-amber-800 inline-block" /> Existing</span>
                    <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-slate-100 dark:bg-slate-700 inline-block" /> Skipped</span>
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-100 dark:border-slate-800 text-[10px] font-bold text-slate-400 uppercase tracking-wider bg-slate-50/50 dark:bg-slate-800/30">
                      <th className="py-2 pl-5 pr-2 text-left w-10">
                        <input type="checkbox"
                          checked={rows.length > 0 && rows.every(r => r.selected)}
                          onChange={toggleAllSelected}
                          className="rounded border-slate-300 text-blue-600"
                        />
                      </th>
                      <th className="py-2 px-3 text-left w-24">Date</th>
                      <th className="py-2 px-3 text-left">
                        <div className="flex items-center gap-1"><Sun className="w-3 h-3 text-amber-500" /> Morning {defaultMilkType === 'both' ? '· Cow' : ''}</div>
                      </th>
                      <th className="py-2 px-3 text-left">
                        <div className="flex items-center gap-1"><Moon className="w-3 h-3 text-indigo-500" /> Evening {defaultMilkType === 'both' ? '· Buffalo' : ''}</div>
                      </th>
                      <th className="py-2 px-3 text-left w-28">Remarks</th>
                      <th className="py-2 pr-5 text-right w-20">Save Row</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50 dark:divide-slate-800/50">
                    {rows.map((row, idx) => (
                      <tr
                        key={row.date}
                        className={`transition-colors ${
                          row.selected ? 'bg-blue-50/30 dark:bg-blue-950/10' : 'hover:bg-slate-50/40 dark:hover:bg-slate-800/20'
                        } ${row.dayName === 'Sun' ? 'bg-amber-50/30 dark:bg-amber-950/10' : ''}`}
                      >
                        {/* Checkbox */}
                        <td className="pl-5 pr-2 py-2.5">
                          <input
                            type="checkbox"
                            checked={row.selected}
                            onChange={e => updateRow(idx, 'selected', e.target.checked)}
                            className="rounded border-slate-300 text-blue-600"
                          />
                        </td>

                        {/* Date */}
                        <td className="px-3 py-2.5">
                          <div className="font-bold text-slate-800 dark:text-slate-100 text-sm">{row.dayNum}</div>
                          <div className={`text-[10px] font-semibold ${row.dayName === 'Sun' ? 'text-amber-500' : 'text-slate-400'}`}>
                            {row.dayName}
                          </div>
                        </td>

                        {/* Morning */}
                        <td className="px-3 py-2.5 align-top">
                          <ShiftCell
                            shift={row.morning}
                            shiftKey="morning"
                            onChange={(field, value) => updateShift(idx, 'morning', field, value)}
                            disabled={isSaving}
                            allowedMilkTypes={allowedCellTypes}
                          />
                        </td>

                        {/* Evening */}
                        <td className="px-3 py-2.5 align-top">
                          <ShiftCell
                            shift={row.evening}
                            shiftKey="evening"
                            onChange={(field, value) => updateShift(idx, 'evening', field, value)}
                            disabled={isSaving}
                            allowedMilkTypes={allowedCellTypes}
                          />
                        </td>

                        {/* Remarks */}
                        <td className="px-3 py-2.5 align-top">
                          <input
                            type="text"
                            placeholder="Notes…"
                            value={row.remarks}
                            onChange={e => updateRow(idx, 'remarks', e.target.value)}
                            disabled={isSaving}
                            className="w-full px-2 py-1.5 text-[11px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-1 focus:ring-blue-400 text-slate-700 dark:text-slate-300"
                          />
                        </td>

                        {/* Save row */}
                        <td className="pr-5 py-2.5 text-right align-top">
                          <button
                            onClick={() => handleSaveRow(idx)}
                            disabled={isSaving}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[10px] font-bold bg-slate-100 dark:bg-slate-800 hover:bg-blue-100 dark:hover:bg-blue-900/30 text-slate-600 dark:text-slate-300 hover:text-blue-700 dark:hover:text-blue-300 rounded-lg transition-colors"
                            title="Save this row"
                          >
                            <Save className="w-3 h-3" /> Save
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* ── Mobile cards ─────────────────────────────────────────────── */}
            <div className="lg:hidden space-y-3">
              <div className="flex items-center justify-between px-1">
                <h3 className="font-bold text-sm text-slate-800 dark:text-slate-100">
                  {MONTH_NAMES[month - 1]} {year} — {selectedCust?.name}
                </h3>
                <button
                  onClick={toggleAllSelected}
                  className="text-xs font-semibold text-blue-600 dark:text-blue-400 flex items-center gap-1"
                >
                  {rows.every(r => r.selected) ? <Square className="w-3.5 h-3.5" /> : <CheckSquare className="w-3.5 h-3.5" />}
                  {rows.every(r => r.selected) ? 'Deselect All' : 'Select All'}
                </button>
              </div>
              {rows.map((row, idx) => (
                <MobileCard
                  key={row.date}
                  row={row}
                  idx={idx}
                  onUpdateShift={updateShift}
                  onUpdateRow={updateRow}
                  disabled={isSaving}
                  allowedMilkTypes={allowedCellTypes}
                />
              ))}
            </div>

            {/* ── Sticky save bar ───────────────────────────────────────────── */}
            <div className="sticky bottom-4 z-20" id="bulk-save-bar">
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl px-4 py-3 shadow-2xl shadow-slate-900/20 dark:shadow-slate-950/50">
                {isSaving ? (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-500" />
                      Saving entries… {saveProgress}%
                    </div>
                    <div className="w-full h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-blue-500 rounded-full transition-all duration-500"
                        style={{ width: `${saveProgress}%` }}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex-1 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-bold text-slate-700 dark:text-slate-200">{selectedCount}</span> selected ·{' '}
                      <span className="font-bold text-blue-600 dark:text-blue-400">{saveableTotal}</span> saveable
                      {stats.dupCount > 0 && <> · <span className="font-bold text-amber-500">{stats.dupCount}</span> existing</>}
                    </div>
                    {getSelectedExistingIds().length > 0 && (
                      <button
                        onClick={() => setShowDeleteConfirm(true)}
                        disabled={isDeleting}
                        className="px-4 py-2 rounded-xl text-xs font-bold border border-rose-200 text-rose-600 hover:bg-rose-50 dark:border-rose-900/50 dark:text-rose-400 dark:hover:bg-rose-950/20 transition-colors flex items-center gap-1.5"
                      >
                        <Trash className="w-3.5 h-3.5" />
                        Delete Selected ({getSelectedExistingIds().length})
                      </button>
                    )}
                    <button
                      onClick={handleSaveSelected}
                      disabled={selectedCount === 0}
                      className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors disabled:opacity-40 disabled:pointer-events-none"
                    >
                      Save Selected ({saveableSelected})
                    </button>
                    <button
                      onClick={handleSaveAll}
                      id="save-month-btn"
                      className="px-4 py-2 rounded-xl text-xs font-bold bg-blue-600 text-white hover:bg-blue-700 transition-colors flex items-center gap-1.5 disabled:opacity-40"
                      disabled={saveableTotal === 0}
                    >
                      <Save className="w-3.5 h-3.5" />
                      Save Entire Month ({saveableTotal})
                    </button>
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>

      {/* ── Confirm save modal ─────────────────────────────────────────────── */}
      {showConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-100 dark:border-slate-800 p-6 max-w-sm w-full space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-950/40 flex items-center justify-center shrink-0">
                <Save className="w-5 h-5 text-blue-500" />
              </div>
              <div>
                <h4 className="font-bold text-slate-800 dark:text-slate-100 text-sm">
                  {showConfirm === 'all' ? 'Save Entire Month?' : 'Save Selected Rows?'}
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {selectedCust?.name} · {MONTH_NAMES[month - 1]} {year}
                </p>
              </div>
            </div>

            <div className="bg-slate-50 dark:bg-slate-800 rounded-xl p-3.5 text-xs space-y-1.5 text-slate-600 dark:text-slate-300">
              <div className="flex items-center gap-2">
                <span className="w-4 h-4 rounded-full bg-blue-100 dark:bg-blue-900/40 text-blue-600 flex items-center justify-center text-[10px] font-bold">✓</span>
                <strong>
                  {showConfirm === 'all' ? saveableTotal : saveableSelected}
                </strong> new entr{(showConfirm === 'all' ? saveableTotal : saveableSelected) === 1 ? 'y' : 'ies'} will be saved
              </div>
              {stats.dupCount > 0 && (
                <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  {stats.dupCount} existing entr{stats.dupCount === 1 ? 'y' : 'ies'} will be skipped
                </div>
              )}
              <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400">
                <span className="w-4 h-4 rounded-full bg-emerald-100 dark:bg-emerald-900/40 text-emerald-600 flex items-center justify-center text-[10px] font-bold">✓</span>
                Reports, billing &amp; dashboard update automatically
              </div>
            </div>

            <div className="flex gap-2 pt-1">
              <button
                onClick={() => setShowConfirm(null)}
                className="flex-1 px-4 py-2.5 rounded-xl text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={confirmSave}
                className="flex-1 px-4 py-2.5 rounded-xl text-xs font-bold bg-blue-600 text-white hover:bg-blue-700 transition-colors"
              >
                Confirm Save
              </button>
            </div>
          </div>
        </div>
      )}
      {/* ── Confirm delete modal ───────────────────────────────────────────── */}
      {showDeleteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-100 dark:border-slate-800 p-6 max-w-sm w-full space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-950/40 flex items-center justify-center shrink-0">
                <Trash className="w-5 h-5 text-rose-500" />
              </div>
              <div>
                <h4 className="font-bold text-slate-800 dark:text-slate-100 text-sm">
                  Delete Selected Entries?
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {selectedCust?.name} · {MONTH_NAMES[month - 1]} {year}
                </p>
              </div>
            </div>

            <div className="bg-rose-50/50 dark:bg-rose-950/10 rounded-xl p-3.5 text-xs text-rose-700 dark:text-rose-300">
              This will permanently delete <strong>{getSelectedExistingIds().length}</strong> saved entries from the database. This action cannot be undone.
            </div>

            <div className="flex gap-2 pt-1">
              <button
                onClick={() => setShowDeleteConfirm(false)}
                className="flex-1 px-4 py-2.5 rounded-xl text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleDeletes}
                className="flex-1 px-4 py-2.5 rounded-xl text-xs font-bold bg-rose-600 text-white hover:bg-rose-700 transition-colors"
              >
                Delete Permanent
              </button>
            </div>
          </div>
        </div>
      )}
    </DashboardLayoutShell>
  );
}
