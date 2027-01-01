'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { DashboardLayoutShell } from '@/components/layout';
import { Card, Badge, Button, Input } from '@/components/ui';
import { Milk, ClipboardCheck, History, AlertCircle, Trash2, Loader2, MessageSquare, CheckCircle2, Edit, AlertTriangle } from 'lucide-react';
import { useAppStore, MilkType, MilkEntryFormData } from '@/lib/store';
import { toLocalDateString, roundRupees } from '@/lib/utils';
import {
  computeMilkPricing,
  priceLiters,
  describeEntry,
  formatLiterInput,
  formatRupeeInput,
  EntryPricingMode,
  MilkPricing,
} from '@/lib/milk';
import { sendPaymentThanksWhatsApp, sendNoMilkWhatsApp } from '@/lib/whatsapp';
import { toast } from 'sonner';

const SHIFT_BADGE: Record<string, 'primary' | 'warning'> = { morning: 'primary', evening: 'warning' };
const TYPE_BADGE: Record<MilkType, 'primary' | 'warning' | 'neutral' | 'secondary'> = {
  cow: 'primary',
  buffalo: 'warning',
  mixed: 'neutral',
  both: 'secondary',
};

export default function MilkEntryPage() {
  const customers = useAppStore((state) => state.customers);
  const milkEntries = useAppStore((state) => state.milkEntries);
  const addMilkEntry = useAppStore((state) => state.addMilkEntry);
  const deleteMilkEntry = useAppStore((state) => state.deleteMilkEntry);
  const addPayment = useAppStore((state) => state.addPayment);
  const checkExistingMilkEntry = useAppStore((state) => state.checkExistingMilkEntry);

  const [customerId, setCustomerId] = useState('');
  const [quantity, setQuantity] = useState('');
  const [entryMode, setEntryMode] = useState<EntryPricingMode>('liters');
  const [shift, setShift] = useState<'morning' | 'evening'>('morning');
  const [date, setDate] = useState(''); // Initialized in useEffect to avoid hydration mismatch
  const [entryMilkType, setEntryMilkType] = useState<'cow' | 'buffalo'>('cow');
  const [isSaving, setIsSaving] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentLang, setPaymentLang] = useState<'english' | 'marathi'>('english');
  // Snapshot of the milk pricing when the "Paid" modal was opened, so the
  // payment stays tied to what the shopkeeper saw even if the form changes.
  const [spotPricing, setSpotPricing] = useState<MilkPricing | null>(null);

  useEffect(() => {
    setDate(toLocalDateString());
  }, []);

  // Deletion States
  const [entryToDelete, setEntryToDelete] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  // Edit States
  const [entryToEdit, setEntryToEdit] = useState<typeof milkEntries[0] | null>(null);
  const [editQuantity, setEditQuantity] = useState('');
  const [editMode, setEditMode] = useState<EntryPricingMode>('liters');
  const [editShift, setEditShift] = useState<'morning' | 'evening'>('morning');
  const [editMilkType, setEditMilkType] = useState<'cow' | 'buffalo'>('cow');
  const [isEditing, setIsEditing] = useState(false);
  const [editPricing, setEditPricing] = useState<MilkPricing | null>(null);
  // Duplicate Entry Confirmation
  const [showDuplicateConfirm, setShowDuplicateConfirm] = useState(false);
  const [pendingEntry, setPendingEntry] = useState<MilkEntryFormData | null>(null);

  // Set first customer once loaded
  useEffect(() => {
    if (customers.length > 0 && !customerId) {
      const params = new URLSearchParams(window.location.search);
      const urlCustId = params.get('customerId');
      if (urlCustId && customers.find(c => c.id === urlCustId)) {
        setCustomerId(urlCustId);
      } else {
        setCustomerId(customers[0].id);
      }
    }
  }, [customers, customerId]);

  const selectedCust = customers.find(c => c.id === customerId);
  const isBothType = selectedCust?.milkType === 'both';

  // Determine rate based on milk type selection
  const effectiveRate = isBothType
    ? (entryMilkType === 'cow' ? selectedCust!.rateCow : selectedCust!.rateBuffalo)
    : selectedCust?.rate ?? 0;

  // Effective milk type for the entry
  const effectiveMilkType: MilkType = isBothType ? entryMilkType : (selectedCust?.milkType ?? 'cow');

  // Live conversion for the value currently typed in either Liters or Rupees mode.
  const pricing = useMemo(
    () => computeMilkPricing(entryMode, Number(quantity || 0), effectiveRate),
    [entryMode, quantity, effectiveRate]
  );
  const hasInput = quantity.trim() !== '';

  // Switch between liters and rupees while keeping the current value converted.
  const handleModeChange = (nextMode: EntryPricingMode) => {
    if (nextMode === entryMode) return;
    const value = Number(quantity);
    if (hasInput && Number.isFinite(value) && value > 0 && effectiveRate > 0) {
      if (nextMode === 'rupees') {
        const converted = priceLiters(value, effectiveRate);
        setQuantity(converted.error ? '' : formatRupeeInput(converted.amount));
      } else {
        const converted = computeMilkPricing('rupees', value, effectiveRate);
        setQuantity(converted.error ? '' : formatLiterInput(converted.liters));
      }
    }
    setEntryMode(nextMode);
  };

  // Copy the most recent earlier entry for the same customer / milk type / shift.
  const handleCopyPrevious = () => {
    if (!customerId || !selectedCust) return;
    const referenceDate = date || toLocalDateString();
    const prev = milkEntries.find(
      e =>
        e.customerId === customerId &&
        e.milkType === effectiveMilkType &&
        e.shift === shift &&
        e.date < referenceDate
    );
    if (!prev) {
      toast.error(`No earlier ${shift} ${effectiveMilkType} entry found for ${selectedCust.name}.`);
      return;
    }
    if (entryMode === 'liters') {
      setQuantity(formatLiterInput(prev.quantity));
      toast.success(`Copied ${formatLiterInput(prev.quantity)} L from ${prev.date} (${prev.shift})`);
    } else {
      // Rupees mode copies what the customer actually paid on that entry.
      setQuantity(formatRupeeInput(prev.amount));
      toast.success(`Copied ₹${formatRupeeInput(prev.amount)} from ${prev.date} (${prev.shift})`);
    }
  };

  const validateEntry = (): MilkPricing | null => {
    if (!customerId) {
      toast.error('Please select a customer.');
      return null;
    }
    if (!selectedCust) {
      toast.error('Selected customer not found. Please refresh.');
      return null;
    }
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      toast.error('Please choose a valid date.');
      return null;
    }
    if (!hasInput) {
      toast.error(entryMode === 'rupees' ? 'Enter an amount in ₹.' : 'Enter a quantity in liters.');
      return null;
    }
    const result = computeMilkPricing(entryMode, Number(quantity), effectiveRate);
    if (result.error) {
      toast.error(result.error);
      return null;
    }
    return result;
  };

  const buildEntryPayload = (p: MilkPricing): MilkEntryFormData => ({
    customerId,
    customerName: selectedCust!.name,
    date,
    shift,
    quantity: p.liters,
    rate: p.rate,
    milkType: effectiveMilkType,
    amount: p.amount,
    pricingMethod: p.pricingMethod,
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const p = validateEntry();
    if (!p) return;

    // Build the entry payload first to get all the form data
    const entryPayload = buildEntryPayload(p);

    // Check for existing entry with same customer/date/shift/milkType
    const existing = await checkExistingMilkEntry(entryPayload.customerId, entryPayload.date, entryPayload.shift, entryPayload.milkType);
    if (existing) {
      // Store the pending entry and show confirmation dialog
      setPendingEntry(entryPayload);
      setShowDuplicateConfirm(true);
      return;
    }

    setIsSaving(true);
    try {
      const result = await addMilkEntry(entryPayload);
      const saved = result.entry;
      const summary = describeEntry(entryMode, saved.quantity, saved.amount, saved.rate);
      const typeLabel = saved.pricingMethod === 'amount' ? `fixed ₹ entry at ₹${saved.rate}/L` : saved.milkType;
      if (result.updated) {
        toast.success(`✓ Entry already existed — updated to ${summary} for ${saved.customerName} (${typeLabel})`);
      } else {
        toast.success(`✓ Logged ${summary} for ${saved.customerName} (${typeLabel})`);
      }
      if (entryMode === 'rupees' && Math.abs(saved.amount - p.amount) >= 0.005) {
        toast.info(
          `Ledger amount is ₹${saved.amount.toFixed(2)} (liters × rate). Run the latest database migration to store fixed rupee amounts exactly.`,
          { duration: 8000 }
        );
      }
      setQuantity('');
    } catch (err: any) {
      toast.error(err.message || 'Failed to save entry. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const handlePaidClick = () => {
    const p = validateEntry();
    if (!p) return;
    setSpotPricing(p);
    setPaymentAmount(formatRupeeInput(p.amount));
    // Default to customer's language, but allow override
    setPaymentLang(selectedCust?.messageLanguage || 'english');
    setShowPaymentModal(true);
  };

  const adjustPaymentAmount = (next: number) => {
    setPaymentAmount(String(Math.max(0, roundRupees(next))));
  };

  const handleProcessPayment = async (method: 'cash' | 'upi') => {
    const pricingSnapshot = spotPricing;
    const cust = selectedCust;
    if (!pricingSnapshot || !cust) return;

    const payAmount = roundRupees(Number(paymentAmount));
    if (!Number.isFinite(payAmount) || payAmount <= 0) {
      toast.error('Enter a payment amount greater than ₹0 (or use Save Entry to log it unpaid).');
      return;
    }

    setShowPaymentModal(false);
    setIsSaving(true);
    try {
      // 1. Log (or update) the milk entry using the pricing captured when the modal opened.
      await addMilkEntry({ ...buildEntryPayload(pricingSnapshot), customerId: cust.id, customerName: cust.name });

      // 2. Record the spot payment. If this fails, the milk entry stays saved and
      //    we tell the user clearly instead of pretending nothing happened.
      try {
        await addPayment({
          customerId: cust.id,
          customerName: cust.name,
          amount: payAmount,
          date,
          method,
        });
      } catch (payErr: any) {
        console.error('Spot payment failed after milk entry saved:', payErr?.message ?? payErr);
        toast.error(
          `Milk entry saved, but the payment could not be recorded. Add the ₹${payAmount.toFixed(2)} payment from the Payments page.`
        );
        setQuantity('');
        return;
      }

      toast.success(`✓ Logged & paid ₹${payAmount.toFixed(2)} via ${method.toUpperCase()} for ${cust.name}`, {
        action: {
          label: 'Send Thanks',
          onClick: () => {
            const opened = sendPaymentThanksWhatsApp({
              custName: cust.name,
              phone: cust.phone,
              amount: payAmount,
              date,
              method,
              lang: paymentLang,
            });
            if (!opened) {
              toast.error('Add a valid 10-digit mobile number for this customer to send WhatsApp.');
            }
          },
        },
        duration: 10000,
      });
      setQuantity('');
    } catch (err: any) {
      toast.error(err.message || 'Failed to save the milk entry. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteEntry = async () => {
    if (!entryToDelete) return;
    setIsDeleting(true);
    try {
      await deleteMilkEntry(entryToDelete);
      toast.success('✓ Milk entry deleted and balances recalculated successfully.');
      setEntryToDelete(null);
    } catch (err: any) {
      toast.error(err.message || 'Failed to delete entry.');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleEditClick = (entry: typeof milkEntries[0]) => {
    setEntryToEdit(entry);
    setEditQuantity(entry.pricingMethod === 'amount' ? formatRupeeInput(entry.amount) : formatLiterInput(entry.quantity));
    setEditMode(entry.pricingMethod === 'amount' ? 'rupees' : 'liters');
    setEditShift(entry.shift);
    setEditMilkType(entry.milkType === 'cow' ? 'cow' : 'buffalo');
    // Initialize live pricing
    const cust = customers.find(c => c.id === entry.customerId);
    const rate = cust?.milkType === 'both'
      ? (entry.milkType === 'cow' ? cust.rateCow : cust.rateBuffalo)
      : cust?.rate ?? 0;
    const p = computeMilkPricing(entry.pricingMethod === 'amount' ? 'rupees' : 'liters', entry.pricingMethod === 'amount' ? entry.amount : entry.quantity, rate);
    setEditPricing(p);
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!entryToEdit) return;
    
    const cust = customers.find(c => c.id === entryToEdit.customerId);
    if (!cust) return;

    const effectiveRate = cust.milkType === 'both'
      ? (editMilkType === 'cow' ? cust.rateCow : cust.rateBuffalo)
      : cust.rate ?? 0;

    const p = computeMilkPricing(editMode, Number(editQuantity), effectiveRate);
    if (p.error) {
      toast.error(p.error);
      return;
    }

    setIsEditing(true);
    try {
      await addMilkEntry({
        customerId: entryToEdit.customerId,
        customerName: cust.name,
        date: entryToEdit.date,
        shift: editShift,
        quantity: p.liters,
        rate: p.rate,
        milkType: editMilkType,
        amount: p.amount,
        pricingMethod: p.pricingMethod,
      });
      toast.success('✓ Entry updated successfully!');
      setEntryToEdit(null);
    } catch (err: any) {
      toast.error(err.message || 'Failed to update entry.');
    } finally {
      setIsEditing(false);
    }
  };

  const handleQuickAdd = (val: number) => {
    const current = Number(quantity) || 0;
    const next = current + val;
    setQuantity(entryMode === 'liters' ? formatLiterInput(next) : String(roundRupees(next)));
  };

  const handleNoMilkWhatsApp = () => {
    if (!selectedCust) {
      toast.error('Select a customer first.');
      return;
    }
    const opened = sendNoMilkWhatsApp({
      custName: selectedCust.name,
      phone: selectedCust.phone,
      lang: paymentLang,
    });
    if (!opened) {
      toast.error('Add a valid 10-digit mobile number for this customer to send WhatsApp.');
    }
  };

  const pathname = usePathname();
  const normalizedPathname = pathname.replace(/\/$/, '');
  const tabs = [
    { href: '/milk-entry',            label: 'Daily Entry' },
    { href: '/milk-entry/bulk-historical', label: 'Bulk Historical Entry' },
  ];

  const paymentValue = roundRupees(Number(paymentAmount));
  const paymentInvalid = !Number.isFinite(paymentValue) || paymentValue <= 0;

  return (
    <DashboardLayoutShell title="Daily Milk Entry">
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

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

        {/* Entry Form */}
        <div>
          <Card title="Record Collection" subtitle="Log morning or evening milk yield">
            {customers.length === 0 ? (
              <div className="flex flex-col items-center gap-3 py-8 text-center">
                <AlertCircle className="w-8 h-8 text-amber-400" />
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  No customers found.<br />
                  <span className="font-semibold text-blue-600">Add a customer first</span> from the Customers page.
                </p>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                {/* Customer */}
                <div className="space-y-2">
                  <label className="text-sm font-semibold text-slate-600 dark:text-slate-400 block">Customer</label>
                  <select
                    className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-base text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    value={customerId}
                    onChange={e => { setCustomerId(e.target.value); setEntryMilkType('cow'); }}
                    disabled={isSaving}
                    required
                  >
                    <option value="">— Select customer —</option>
                    {customers.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.milkType === 'both' ? `Cow ₹${c.rateCow}/L · Buffalo ₹${c.rateBuffalo}/L` : `${c.milkType} · ₹${c.rate}/L`})
                      </option>
                    ))}
                  </select>
                </div>

                {/* For "both" type: show cow/buffalo toggle */}
                {isBothType && (
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-slate-500 dark:text-slate-400">Milk Type for This Entry</label>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setEntryMilkType('cow')}
                        className={`py-2.5 text-xs font-semibold rounded-xl border transition-all ${
                          entryMilkType === 'cow'
                            ? 'bg-blue-600 text-white border-blue-600 shadow-md shadow-blue-200'
                            : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        Cow — ₹{selectedCust?.rateCow}/L
                      </button>
                      <button
                        type="button"
                        onClick={() => setEntryMilkType('buffalo')}
                        className={`py-2.5 text-xs font-semibold rounded-xl border transition-all ${
                          entryMilkType === 'buffalo'
                            ? 'bg-amber-500 text-white border-amber-500 shadow-md shadow-amber-200'
                            : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        Buffalo — ₹{selectedCust?.rateBuffalo}/L
                      </button>
                    </div>
                  </div>
                )}

                {/* Shift + Date */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <label className="text-sm font-semibold text-slate-600 dark:text-slate-400 block">Shift</label>
                    <select
                      className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-base text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      value={shift}
                      onChange={e => setShift(e.target.value as any)}
                      disabled={isSaving}
                    >
                      <option value="morning">Morning</option>
                      <option value="evening">Evening</option>
                    </select>
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-semibold text-slate-600 dark:text-slate-400 block">Date</label>
                    <input
                      type="date"
                      className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-base text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      value={date}
                      onChange={e => setDate(e.target.value)}
                      disabled={isSaving}
                    />
                  </div>
                </div>

                {/* Quantity */}
                <div className="space-y-4">
                  {/* L / ₹ mode toggle */}
                  <div className="space-y-2">
                    <label className="text-sm font-semibold text-slate-600 dark:text-slate-400 block">
                      {entryMode === 'liters' ? 'Quantity (Liters)' : 'Amount (₹)'}
                    </label>
                    <div className="flex bg-slate-100 dark:bg-slate-800 rounded-lg p-1 gap-1">
                      <button
                        type="button"
                        onClick={() => handleModeChange('liters')}
                        className={`flex-1 py-2.5 text-base font-bold rounded-lg transition-all ${
                          entryMode === 'liters'
                            ? 'bg-blue-600 text-white shadow-sm'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-300'
                        }`}
                      >Liters</button>
                      <button
                        type="button"
                        onClick={() => handleModeChange('rupees')}
                        className={`flex-1 py-2.5 text-base font-bold rounded-lg transition-all ${
                          entryMode === 'rupees'
                            ? 'bg-emerald-600 text-white shadow-sm'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-300'
                        }`}
                      >₹ Rupees</button>
                    </div>
                  </div>

                  <div className="space-y-3 sm:flex sm:items-end sm:gap-3">
                    <div className="space-y-2 flex-1">
                      <label className="text-sm font-semibold text-slate-600 dark:text-slate-400 block">
                        {entryMode === 'liters' ? 'Quantity (L)' : 'Amount (₹)'}
                      </label>
                      <input
                        type="number"
                        step={entryMode === 'liters' ? '0.001' : '0.01'}
                        min="0"
                        inputMode="decimal"
                        placeholder={entryMode === 'liters' ? 'e.g. 2.5' : 'e.g. 150'}
                        value={quantity}
                        onChange={e => setQuantity(e.target.value)}
                        required
                        disabled={isSaving}
                        className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-lg text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                    </div>
                    <div className="flex flex-col sm:flex-row gap-3 w-full sm:w-auto">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={handleCopyPrevious}
                        disabled={isSaving || !customerId}
                        title={`Copy previous ${shift} ${effectiveMilkType} entry`}
                        className="flex-1 py-3 px-4 rounded-xl text-sm font-semibold border border-blue-200 dark:border-blue-900/50 bg-blue-50/50 hover:bg-blue-100 dark:bg-blue-950/20 text-blue-600 dark:text-blue-400 min-h-[48px] flex items-center justify-center gap-2"
                      >
                        <History className="w-4 h-4" /> Copy Previous
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={handleNoMilkWhatsApp}
                        disabled={isSaving || !customerId}
                        className="flex-1 py-3 px-4 rounded-xl text-sm font-semibold border border-rose-200 dark:border-rose-900/50 bg-rose-50/50 hover:bg-rose-100 dark:bg-rose-950/20 text-rose-600 dark:text-rose-400 min-h-[48px] flex items-center justify-center gap-2"
                      >
                        <MessageSquare className="w-4 h-4" /> No Milk
                      </Button>
                      <Button
                        type="button"
                        variant="primary"
                        onClick={handlePaidClick}
                        disabled={isSaving || !customerId || !hasInput}
                        className="flex-1 py-3 px-4 rounded-xl text-sm font-semibold bg-emerald-600 hover:bg-emerald-700 text-white dark:bg-emerald-700 dark:hover:bg-emerald-800 min-h-[48px] flex items-center justify-center gap-2 shadow-md shadow-emerald-100 dark:shadow-none"
                      >
                        <CheckCircle2 className="w-4 h-4" /> Paid
                      </Button>
                    </div>
                  </div>

                  {/* Unified Quick Add Buttons */}
                  <div className="bg-slate-50 dark:bg-slate-800/50 p-3 rounded-xl border border-slate-100 dark:border-slate-800 space-y-3">
                    <label className="text-sm font-semibold text-slate-600 dark:text-slate-400 block">
                      Quick Add — {entryMode === 'liters' ? 'Liters' : 'Rupees'}
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {entryMode === 'liters'
                        ? [0.25, 0.5, 0.75, 1].map(val => (
                            <button
                              key={`L-${val}`}
                              type="button"
                              onClick={() => handleQuickAdd(val)}
                              className="px-4 py-2 bg-white border border-blue-100 text-blue-700 hover:bg-blue-50 hover:border-blue-200 dark:bg-slate-900 dark:border-blue-900/50 dark:text-blue-400 dark:hover:bg-blue-900/30 text-sm font-bold rounded-lg shadow-sm transition-all min-h-[44px]"
                            >
                              +{val} L
                            </button>
                          ))
                        : [2, 3, 5, 10].map(val => (
                            <button
                              key={`Rs-${val}`}
                              type="button"
                              onClick={() => handleQuickAdd(val)}
                              className="px-4 py-2 bg-white border border-emerald-100 text-emerald-700 hover:bg-emerald-50 hover:border-emerald-200 dark:bg-slate-900 dark:border-emerald-900/50 dark:text-emerald-400 dark:hover:bg-emerald-900/30 text-sm font-bold rounded-lg shadow-sm transition-all min-h-[44px]"
                            >
                              +₹{val}
                            </button>
                          ))
                      }
                    </div>
                  </div>
                </div>

                {/* Live Amount Preview */}
                {hasInput && effectiveRate > 0 && !pricing.error && (
                  <div className="text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800 rounded-lg px-3 py-2 space-y-0.5">
                    {entryMode === 'liters' ? (
                      <div>
                        Rate: <span className="font-semibold">₹{effectiveRate}/L</span>
                        {' · '}Qty: <span className="font-bold text-slate-800 dark:text-slate-100">{formatLiterInput(pricing.liters)} L</span>
                        {' · '}Amount: <span className="font-bold text-slate-800 dark:text-slate-100">₹{pricing.amount.toFixed(2)}</span>
                      </div>
                    ) : (
                      <>
                        <div>
                          Amount: <span className="font-bold text-slate-800 dark:text-slate-100">₹{pricing.amount.toFixed(2)}</span>
                          {' · '}Approx qty: <span className="font-bold text-slate-800 dark:text-slate-100">≈ {formatLiterInput(pricing.liters)} L</span>
                          {' '}@ <span className="font-semibold">₹{effectiveRate}/L</span>
                        </div>
                        <div className="text-[10px] text-slate-400 dark:text-slate-500">
                          Billed exactly as ₹{pricing.amount.toFixed(2)}; liters are shown for stock records only.
                        </div>
                      </>
                    )}
                  </div>
                )}
                {hasInput && pricing.error && (
                  <div className="text-xs text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/20 rounded-lg px-3 py-2 flex items-start gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                    <span>{pricing.error}</span>
                  </div>
                )}

                 <Button type="submit" variant="primary" disabled={isSaving || !customerId} className="w-full gap-2 py-3 rounded-2xl font-bold shadow-md shadow-blue-200 dark:shadow-none">
                   <ClipboardCheck className="w-4 h-4" />
                   {isSaving ? 'Saving...' : 'Save Entry'}
                 </Button>
              </form>
            )}
          </Card>
        </div>

        {/* Entries Table */}
        <div className="lg:col-span-2">
          <Card title="Recent Entries" subtitle="Latest milk collection records">
            {milkEntries.length === 0 ? (
              <div className="py-12 text-center">
                <Milk className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
                <p className="text-sm text-slate-400 dark:text-slate-500">No entries yet. Log your first collection above.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 dark:border-slate-800 text-slate-500 dark:text-slate-400 uppercase font-semibold">
                      <th className="py-3 px-3">Date</th>
                      <th className="py-3 px-3">Customer</th>
                      <th className="py-3 px-3">Type</th>
                      <th className="py-3 px-3">Shift</th>
                      <th className="py-3 px-3">Qty</th>
                      <th className="py-3 px-3">Rate</th>
                      <th className="py-3 px-3 text-right">Amount</th>
                      <th className="py-3 px-3 text-center">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50 dark:divide-slate-800/50">
                    {milkEntries.slice(0, 50).map(entry => (
                      <tr key={entry.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-900/30 transition-colors">
                        <td className="py-3 px-3 text-slate-500 dark:text-slate-400">{entry.date}</td>
                        <td className="py-3 px-3 font-semibold text-slate-800 dark:text-slate-100">{entry.customerName}</td>
                        <td className="py-3 px-3">
                          <Badge variant={TYPE_BADGE[entry.milkType ?? 'cow']} className="capitalize text-[10px]">
                            {entry.milkType ?? 'cow'}
                          </Badge>
                        </td>
                        <td className="py-3 px-3">
                          <Badge variant={SHIFT_BADGE[entry.shift]} className="capitalize text-[10px]">
                            {entry.shift}
                          </Badge>
                        </td>
                        <td
                          className="py-3 px-3 font-medium"
                          title={entry.pricingMethod === 'amount' ? 'Fixed ₹ amount entry — liters are approximate' : undefined}
                        >
                          {entry.pricingMethod === 'amount' ? '≈ ' : ''}{formatLiterInput(entry.quantity)} L
                        </td>
                        <td className="py-3 px-3 text-slate-500 dark:text-slate-400">₹{entry.rate}/L</td>
                        <td className="py-3 px-3 text-right font-bold">
                          <span className={entry.isPaid 
                            ? 'text-emerald-600 dark:text-emerald-400' 
                            : 'text-rose-600 dark:text-rose-400'}>
                            ₹{entry.amount.toFixed(2)}
                          </span>
                          {entry.pricingMethod === 'amount' && (
                            <span className="ml-1 text-[9px] font-bold text-emerald-600 dark:text-emerald-400">FIXED ₹</span>
                          )}
                          <span className={`ml-1.5 text-[9px] font-bold ${entry.isPaid 
                            ? 'text-emerald-600 dark:text-emerald-400' 
                            : 'text-rose-600 dark:text-rose-400'}`}>
                            {entry.isPaid ? '✓ Paid' : '✗ Unpaid'}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-center">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              onClick={() => handleEditClick(entry)}
                              className="p-1.5 text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/30 rounded-lg transition-colors"
                              title="Edit entry"
                            >
                              <Edit className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => setEntryToDelete(entry.id)}
                              className="p-1.5 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 rounded-lg transition-colors"
                              title="Delete entry"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>

      </div>

      {/* Confirmation Dialog Overlay for Milk Entry Deletion */}
      {entryToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
          <div className="w-full max-w-sm bg-white rounded-2xl border border-slate-200 p-6 shadow-2xl space-y-4">
            <div className="flex items-center gap-3 text-rose-600">
              <div className="w-10 h-10 bg-rose-50 rounded-xl flex items-center justify-center">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-slate-800 text-sm">Delete Milk Entry?</h3>
                <p className="text-[11px] text-slate-500">This action cannot be undone.</p>
              </div>
            </div>
            
            <p className="text-xs text-slate-600">
              Are you sure you want to permanently delete this milk collection entry? Customer balance dues and analytics will be recalculated automatically.
            </p>

            <div className="flex gap-2 justify-end pt-2">
              <Button 
                variant="outline" 
                size="sm" 
                onClick={() => setEntryToDelete(null)}
                disabled={isDeleting}
                className="px-4 py-2 text-xs font-semibold rounded-xl"
              >
                Cancel
              </Button>
              <Button 
                variant="primary" 
                size="sm" 
                onClick={handleDeleteEntry}
                disabled={isDeleting}
                className="px-4 py-2 text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white rounded-xl flex items-center gap-1.5"
              >
                {isDeleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Yes, Delete
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Duplicate Entry Confirmation Dialog */}
      {showDuplicateConfirm && pendingEntry && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
          <div className="w-full max-w-sm bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-2xl space-y-4 animate-scale-in">
            <div className="flex items-center gap-3 text-amber-600">
              <div className="w-10 h-10 bg-amber-50 dark:bg-amber-950/25 rounded-xl flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-slate-800 dark:text-slate-100 text-sm">Duplicate Entry Detected</h3>
                <p className="text-[11px] text-amber-600 font-semibold uppercase tracking-wide">An entry already exists for this combination</p>
              </div>
            </div>
            
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              An entry for <strong>{pendingEntry.customerName || 'this customer'}</strong> on <strong>{pendingEntry.date}</strong> 
              ({pendingEntry.shift}) for <strong>{pendingEntry.pricingMethod === 'amount' ? 'fixed ₹ amount' : pendingEntry.milkType}</strong> 
              already exists. Saving again will <strong>update the existing entry</strong> with the new quantity/amount.
            </p>

            <div className="flex gap-2 justify-end pt-2">
              <Button 
                variant="outline" 
                size="sm" 
                onClick={() => { setShowDuplicateConfirm(false); setPendingEntry(null); }}
                className="px-4 py-2 text-xs font-semibold rounded-xl"
              >
                Cancel
              </Button>
              <Button 
                variant="primary" 
                size="sm" 
                onClick={async () => {
                  if (!pendingEntry) return;
                  setShowDuplicateConfirm(false);
                  setIsSaving(true);
                  try {
                    const result = await addMilkEntry(pendingEntry);
                    const saved = result.entry;
                    const summary = describeEntry(saved.pricingMethod === 'amount' ? 'rupees' : 'liters', saved.quantity, saved.amount, saved.rate);
                    const typeLabel = saved.pricingMethod === 'amount' ? `fixed ₹ entry at ₹${saved.rate}/L` : saved.milkType;
                    if (result.updated) {
                      toast.success(`✓ Entry already existed — updated to ${summary} for ${saved.customerName} (${typeLabel})`);
                    } else {
                      toast.success(`✓ Logged ${summary} for ${saved.customerName} (${typeLabel})`);
                    }
                    setQuantity('');
                    setPendingEntry(null);
                  } catch (err: any) {
                    toast.error(err.message || 'Failed to save entry. Please try again.');
                  } finally {
                    setIsSaving(false);
                  }
                }}
                disabled={isSaving}
                className="px-4 py-2 text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white rounded-xl flex items-center gap-1.5"
              >
                {isSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Update Existing Entry
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Payment Mode Selection Modal Overlay */}
      {showPaymentModal && spotPricing && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-slate-950/65 backdrop-blur-xs">
          <div className="w-full max-w-sm bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-2xl space-y-5 animate-slide-up">
            <div className="text-center space-y-1">
              <h3 className="font-extrabold text-slate-850 dark:text-slate-100 text-sm uppercase tracking-wide">Adjust Spot Payment</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Adjust how much {selectedCust?.name} paid today
              </p>
            </div>

            {/* Adjustable Price Display */}
            <div className="flex items-center justify-center gap-4 py-2 border-y border-slate-100 dark:border-slate-800">
              <button 
                type="button"
                onClick={() => adjustPaymentAmount(paymentValue - 1)}
                className="w-10 h-10 rounded-xl border border-slate-250 dark:border-slate-700 flex items-center justify-center font-extrabold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 text-lg transition-colors cursor-pointer"
              >
                -
              </button>
              <div className="text-center min-w-[110px]">
                <div className="flex items-center justify-center gap-1">
                  <span className="text-2xl font-black text-slate-800 dark:text-slate-100">₹</span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    inputMode="decimal"
                    value={paymentAmount}
                    onChange={e => setPaymentAmount(e.target.value)}
                    aria-label="Payment amount in rupees"
                    className="w-24 text-center text-2xl font-black text-slate-800 dark:text-slate-100 bg-transparent border-b border-dashed border-slate-300 dark:border-slate-600 focus:outline-none focus:border-emerald-500 py-0.5"
                  />
                </div>
                <p className="text-[10px] text-slate-400 dark:text-slate-550 mt-1">
                  Milk cost: ₹{spotPricing.amount.toFixed(2)}{' '}
                  {spotPricing.mode === 'rupees'
                    ? `(fixed ₹, ≈ ${formatLiterInput(spotPricing.liters)} L @ ₹${spotPricing.rate}/L)`
                    : `(${formatLiterInput(spotPricing.liters)} L × ₹${spotPricing.rate}/L)`}
                </p>
              </div>
              <button 
                type="button"
                onClick={() => adjustPaymentAmount(paymentValue + 1)}
                className="w-10 h-10 rounded-xl border border-slate-250 dark:border-slate-700 flex items-center justify-center font-extrabold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 text-lg transition-colors cursor-pointer"
              >
                +
              </button>
            </div>

            {/* Quick Adjustment buttons */}
            <div className="space-y-3.5">
              <div className="flex flex-col gap-2">
                <div className="flex justify-center gap-1.5 items-center">
                  <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider min-w-[60px]">Pay Extra:</span>
                  <div className="flex gap-1.5">
                    {[2, 3, 5, 10].map(val => (
                      <button
                        key={`add-pay-${val}`}
                        type="button"
                        onClick={() => adjustPaymentAmount(paymentValue + val)}
                        className="px-2.5 py-1 bg-emerald-50 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-400 text-xs font-black rounded-lg border border-emerald-100 dark:border-emerald-900/50 hover:bg-emerald-100 dark:hover:bg-emerald-900/30 transition-all cursor-pointer"
                      >
                        +₹{val}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex justify-center gap-1.5 items-center">
                  <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider min-w-[60px]">Pay Less:</span>
                  <div className="flex gap-1.5">
                    {[2, 3, 5, 10].map(val => (
                      <button
                        key={`sub-pay-${val}`}
                        type="button"
                        onClick={() => adjustPaymentAmount(paymentValue - val)}
                        className="px-2.5 py-1 bg-rose-50 dark:bg-rose-950/20 text-rose-700 dark:text-rose-400 text-xs font-black rounded-lg border border-rose-100 dark:border-rose-900/50 hover:bg-rose-100 dark:hover:bg-rose-900/30 transition-all cursor-pointer"
                      >
                        -₹{val}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Language Selector for WhatsApp */}
            <div className="space-y-2 pt-2">
              <label className="text-xs font-semibold text-slate-600 dark:text-slate-400 block">WhatsApp Language</label>
              <select
                value={paymentLang}
                onChange={e => setPaymentLang(e.target.value as 'english' | 'marathi')}
                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="english">English</option>
                <option value="marathi">Marathi (मराठी)</option>
              </select>
            </div>

            {/* UPI and Cash Buttons */}
            <div className="grid grid-cols-2 gap-3.5 pt-2">
              <button
                type="button"
                onClick={() => handleProcessPayment('upi')}
                disabled={paymentInvalid}
                className="flex flex-col items-center justify-center p-3.5 bg-blue-50 hover:bg-blue-100 disabled:opacity-40 disabled:cursor-not-allowed dark:bg-blue-950/20 dark:hover:bg-blue-950/45 border border-blue-100 dark:border-blue-900/50 rounded-2xl transition-all cursor-pointer group"
              >
                <div className="w-8 h-8 rounded-lg bg-blue-500/10 text-blue-600 flex items-center justify-center font-bold mb-1.5 group-hover:scale-105 transition-transform text-xs">
                  UPI
                </div>
                <span className="text-[11px] font-bold text-blue-700 dark:text-blue-400">Pay via UPI</span>
              </button>
              <button
                type="button"
                onClick={() => handleProcessPayment('cash')}
                disabled={paymentInvalid}
                className="flex flex-col items-center justify-center p-3.5 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-40 disabled:cursor-not-allowed dark:bg-emerald-950/20 dark:hover:bg-emerald-950/45 border border-emerald-100 dark:border-emerald-900/50 rounded-2xl transition-all cursor-pointer group"
              >
                <div className="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-600 flex items-center justify-center font-bold mb-1.5 group-hover:scale-105 transition-transform text-xs">
                  💵
                </div>
                <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">Pay via Cash</span>
              </button>
            </div>
            {paymentInvalid && (
              <p className="text-[11px] text-rose-600 dark:text-rose-400 text-center -mt-2">
                Enter a payment amount greater than ₹0 to record a payment, or use Save Entry to log it unpaid.
              </p>
            )}

            <Button 
              variant="outline" 
              className="w-full py-2.5 rounded-xl text-xs font-semibold text-slate-500 dark:text-slate-400 dark:border-slate-700"
              onClick={() => setShowPaymentModal(false)}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {/* Edit Entry Modal Overlay */}
      {entryToEdit && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-slate-950/65 backdrop-blur-xs">
          <div className="w-full max-w-sm bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-2xl space-y-5 animate-slide-up">
            <div className="text-center space-y-1">
              <h3 className="font-extrabold text-slate-850 dark:text-slate-100 text-sm uppercase tracking-wide">Edit Milk Entry</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Adjust {entryToEdit.customerName} - {entryToEdit.date} ({entryToEdit.shift})
              </p>
            </div>

            <form onSubmit={handleEditSubmit} className="space-y-4">
              {/* Customer info (read-only) */}
              <div className="bg-slate-50 dark:bg-slate-800/50 p-3 rounded-xl border border-slate-100 dark:border-slate-700 space-y-1">
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">Customer: {entryToEdit.customerName}</p>
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">Date: {entryToEdit.date} • Shift: {entryToEdit.shift}</p>
              </div>

              {/* Milk Type for "both" customers */}
              {(customers.find(c => c.id === entryToEdit.customerId)?.milkType === 'both') && (
                <div className="space-y-2">
                  <label className="text-xs font-semibold text-slate-600 dark:text-slate-400 block">Milk Type</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setEditMilkType('cow')}
                      className={`py-2.5 text-xs font-semibold rounded-xl border transition-all ${
                        editMilkType === 'cow'
                          ? 'bg-blue-600 text-white border-blue-600 shadow-md shadow-blue-200'
                          : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      Cow
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditMilkType('buffalo')}
                      className={`py-2.5 text-xs font-semibold rounded-xl border transition-all ${
                        editMilkType === 'buffalo'
                          ? 'bg-amber-500 text-white border-amber-500 shadow-md shadow-amber-200'
                          : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      Buffalo
                    </button>
                  </div>
                </div>
              )}

              {/* L / ₹ Mode Toggle */}
              <div className="space-y-2">
                <label className="text-xs font-semibold text-slate-600 dark:text-slate-400 block">
                  {editMode === 'liters' ? 'Quantity (Liters)' : 'Amount (₹)'}
                </label>
                <div className="flex bg-slate-100 dark:bg-slate-800 rounded-lg p-1 gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      const val = Number(editQuantity);
                      if (editMode === 'liters') {
                        const converted = priceLiters(val, (customers.find(c => c.id === entryToEdit?.customerId)?.milkType === 'both'
                          ? (editMilkType === 'cow' ? (customers.find(c => c.id === entryToEdit?.customerId)?.rateCow ?? 0) : (customers.find(c => c.id === entryToEdit?.customerId)?.rateBuffalo ?? 0))
                          : (customers.find(c => c.id === entryToEdit?.customerId)?.rate ?? 0)));
                        setEditQuantity(converted.error ? '' : formatRupeeInput(converted.amount));
                      } else {
                        const converted = computeMilkPricing('rupees', val, (customers.find(c => c.id === entryToEdit?.customerId)?.milkType === 'both'
                          ? (editMilkType === 'cow' ? (customers.find(c => c.id === entryToEdit?.customerId)?.rateCow ?? 0) : (customers.find(c => c.id === entryToEdit?.customerId)?.rateBuffalo ?? 0))
                          : (customers.find(c => c.id === entryToEdit?.customerId)?.rate ?? 0)));
                        setEditQuantity(converted.error ? '' : formatLiterInput(converted.liters));
                      }
                      setEditMode(editMode === 'liters' ? 'rupees' : 'liters');
                    }}
                    className={`flex-1 py-2.5 text-sm font-bold rounded-md transition-all ${
                      editMode === 'liters'
                        ? 'bg-blue-600 text-white shadow-sm'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-300'
                    }`}
                  >
                    L
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const val = Number(editQuantity);
                      if (editMode === 'liters') {
                        const converted = priceLiters(val, (customers.find(c => c.id === entryToEdit?.customerId)?.milkType === 'both'
                          ? (editMilkType === 'cow' ? (customers.find(c => c.id === entryToEdit?.customerId)?.rateCow ?? 0) : (customers.find(c => c.id === entryToEdit?.customerId)?.rateBuffalo ?? 0))
                          : (customers.find(c => c.id === entryToEdit?.customerId)?.rate ?? 0)));
                        setEditQuantity(converted.error ? '' : formatRupeeInput(converted.amount));
                      } else {
                        const converted = computeMilkPricing('rupees', val, (customers.find(c => c.id === entryToEdit?.customerId)?.milkType === 'both'
                          ? (editMilkType === 'cow' ? (customers.find(c => c.id === entryToEdit?.customerId)?.rateCow ?? 0) : (customers.find(c => c.id === entryToEdit?.customerId)?.rateBuffalo ?? 0))
                          : (customers.find(c => c.id === entryToEdit?.customerId)?.rate ?? 0)));
                        setEditQuantity(converted.error ? '' : formatLiterInput(converted.liters));
                      }
                      setEditMode(editMode === 'liters' ? 'rupees' : 'liters');
                    }}
                    className={`flex-1 py-2.5 text-sm font-bold rounded-md transition-all ${
                      editMode === 'rupees'
                        ? 'bg-emerald-600 text-white shadow-sm'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-300'
                    }`}
                  >
                    ₹
                  </button>
                </div>
              </div>

              {/* Quantity/Amount Input */}
              <div className="space-y-2">
                <label className="text-xs font-semibold text-slate-600 dark:text-slate-400 block">
                  {editMode === 'liters' ? 'Quantity (L)' : 'Amount (₹)'}
                </label>
                <input
                  type="number"
                  step={editMode === 'liters' ? '0.001' : '0.01'}
                  min="0"
                  inputMode="decimal"
                  placeholder={editMode === 'liters' ? 'e.g. 2.5' : 'e.g. 150'}
                  value={editQuantity}
                  onChange={e => {
                    setEditQuantity(e.target.value);
                    // Update live pricing
                    const cust = customers.find(c => c.id === entryToEdit?.customerId);
                    const rate = cust?.milkType === 'both'
                      ? (editMilkType === 'cow' ? cust.rateCow : cust.rateBuffalo)
                      : cust?.rate ?? 0;
                    const p = computeMilkPricing(editMode, Number(e.target.value || 0), rate);
                    setEditPricing(p);
                  }}
                  required
                  disabled={isEditing}
                  className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-lg text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              {/* Shift Selector */}
              <div className="space-y-2">
                <label className="text-xs font-semibold text-slate-600 dark:text-slate-400 block">Shift</label>
                <select
                  className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-base text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  value={editShift}
                  onChange={e => setEditShift(e.target.value as 'morning' | 'evening')}
                  disabled={isEditing}
                >
                  <option value="morning">Morning</option>
                  <option value="evening">Evening</option>
                </select>
              </div>

              {/* Live Preview */}
              {editPricing && !editPricing.error && (
                <div className="text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800 rounded-lg px-3 py-2 space-y-0.5">
                  {editMode === 'liters' ? (
                    <div>
                      Rate: <span className="font-semibold">₹{editPricing.rate}/L</span>
                      {' · '}Qty: <span className="font-bold text-slate-800 dark:text-slate-100">{formatLiterInput(editPricing.liters)} L</span>
                      {' · '}Amount: <span className="font-bold text-slate-800 dark:text-slate-100">₹{editPricing.amount.toFixed(2)}</span>
                    </div>
                  ) : (
                    <>
                      <div>
                        Amount: <span className="font-bold text-slate-800 dark:text-slate-100">₹{editPricing.amount.toFixed(2)}</span>
                        {' · '}Approx qty: <span className="font-bold text-slate-800 dark:text-slate-100">≈ {formatLiterInput(editPricing.liters)} L</span>
                        {' '}@ <span className="font-semibold">₹{editPricing.rate}/L</span>
                      </div>
                      <div className="text-[10px] text-slate-400 dark:text-slate-500">
                        Billed exactly as ₹{editPricing.amount.toFixed(2)}; liters are shown for stock records only.
                      </div>
                    </>
                  )}
                </div>
              )}

              {editPricing?.error && (
                <div className="text-xs text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/20 rounded-lg px-3 py-2 flex items-start gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  <span>{editPricing.error}</span>
                </div>
              )}

              <div className="flex gap-3 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  className="flex-1 py-3 px-4 rounded-xl text-sm font-semibold border border-slate-250 dark:border-slate-700 bg-slate-50 hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 min-h-[48px]"
                  onClick={() => setEntryToEdit(null)}
                  disabled={isEditing}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  className="flex-1 py-3 px-4 rounded-xl text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white min-h-[48px]"
                  disabled={isEditing}
                >
                  {isEditing ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : 'Save Changes'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </DashboardLayoutShell>
  );
}
