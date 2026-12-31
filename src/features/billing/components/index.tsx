import React, { useState, useEffect, useMemo } from 'react';
import { Card, Button, Badge } from '@/components/ui';
import { Bill } from '../types';
import { useAppStore } from '@/lib/store';
import type { MilkBreakdownType } from '@/lib/billing';
import { computeBillSummary } from '@/lib/billing';
import { roundQuantity, roundRupees, toLocalDateString } from '@/lib/utils';
import { openWhatsApp, sendPaymentThanksWhatsApp } from '@/lib/whatsapp';
import { Printer, Clipboard, Loader2 } from 'lucide-react';
import { Share2 } from 'lucide-react';
import { toast } from 'sonner';

interface BillInvoiceViewProps {
  bill: Bill;
  onClose?: () => void;
}

const BREAKDOWN_LABELS: Record<MilkBreakdownType, { en: string; mr: string }> = {
  cow: { en: 'Cow Milk', mr: 'गाईचे दूध' },
  buffalo: { en: 'Buffalo Milk', mr: 'म्हशीचे दूध' },
  mixed: { en: 'Mixed Milk', mr: 'मिश्र दूध' },
};

function formatQty(qty: number): string {
  return String(roundQuantity(qty));
}

export const BillInvoiceView: React.FC<BillInvoiceViewProps> = ({ bill }) => {
  const customers = useAppStore(state => state.customers);
  const milkEntries = useAppStore(state => state.milkEntries);
  const payments = useAppStore(state => state.payments);
  const expenses = useAppStore(state => state.expenses);
  const addPayment = useAppStore(state => state.addPayment);
  const matchedCust = customers.find(c => c.id === bill.customer_id);
  const phone = matchedCust?.phone || '';

  const [payAmt, setPayAmt] = useState('');
  const [payMethod, setPayMethod] = useState<'cash' | 'upi' | 'bank_transfer'>('cash');
  const [payDate, setPayDate] = useState(() => toLocalDateString());
  const [isSavingPayment, setIsSavingPayment] = useState(false);
  const [billLang, setBillLang] = useState<'english' | 'marathi'>('english');

  const [bizName, setBizName] = useState('DairyLedger');
  const [bizAddress, setBizAddress] = useState('DairyLedger Headquarters, Pune');
  const [bizGreeting, setBizGreeting] = useState('Hello');
  const [bizThankYou, setBizThankYou] = useState('Please clear the dues. Thank you!');

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setBizName((localStorage.getItem('business_name') || 'DairyLedger').trim());
      setBizAddress((localStorage.getItem('business_address') || 'DairyLedger Headquarters, Pune').trim());
      setBizGreeting((localStorage.getItem('whatsapp_greeting') || 'Hello').trim());
      setBizThankYou((localStorage.getItem('whatsapp_thankyou') || 'Please clear the dues. Thank you!').trim());
    }
  }, []);

  // Live statement computed from the store: stored per-entry amounts (no
  // re-pricing), payments and credit settlements on/after the cycle start.
  // Re-renders automatically after a payment is recorded, so totals update live.
  const summary = useMemo(
    () =>
      computeBillSummary({
        customerId: bill.customer_id,
        fromDate: bill.from_date,
        toDate: bill.to_date,
        entries: milkEntries,
        payments,
        expenses,
      }),
    [bill.customer_id, bill.from_date, bill.to_date, milkEntries, payments, expenses]
  );

  const hasStoreData = milkEntries.length > 0 || payments.length > 0 || expenses.length > 0;
  const breakdownRows = hasStoreData ? summary.cycleSummary.rows : [];
  const displayQty = hasStoreData ? summary.cycleSummary.totalQuantity : roundQuantity(Number(bill.total_quantity) || 0);
  const displayAmt = hasStoreData ? summary.cycleSummary.totalAmount : roundRupees(Number(bill.total_amount) || 0);
  const paidAmount = hasStoreData ? summary.cyclePaymentsNet : roundRupees(Number(bill.paid_amount) || 0);
  const balanceForward = hasStoreData ? summary.balanceForward : roundRupees(Number(bill.balance_forward) || 0);
  const netVal = roundRupees(balanceForward + displayAmt - paidAmount);
  const hasDues = netVal > 0.005;
  const avgRate = displayQty > 0 ? roundRupees(displayAmt / displayQty) : 0;
  const liveStatus = hasDues ? 'overdue' : 'paid';

  const buildTextInvoice = () => {
    const isMarathi = billLang === 'marathi';

    let breakdownText = '';
    for (const row of breakdownRows) {
      const label = isMarathi ? BREAKDOWN_LABELS[row.type].mr : `${BREAKDOWN_LABELS[row.type].en} Delivery`;
      breakdownText += isMarathi
        ? `${label}: ${formatQty(row.quantity)} L X ₹${row.rate.toFixed(2)}/L = ₹${row.amount.toFixed(2)}\n`
        : `${label}: ${formatQty(row.quantity)} L X ₹${row.rate.toFixed(2)}/L = ₹${row.amount.toFixed(2)}\n`;
    }
    if (!breakdownText) {
      breakdownText = isMarathi
        ? `दूध प्रमाण: ${formatQty(displayQty)} L\nसरासरी दर: ₹${avgRate.toFixed(2)}/L\n`
        : `Milk Qty: ${formatQty(displayQty)} L\nAvg Rate: ₹${avgRate.toFixed(2)}/L\n`;
    }

    let paymentText = '';
    if (paidAmount > 0.005) {
      paymentText = isMarathi
        ? `जमा रक्कम: -₹${paidAmount.toFixed(2)}\n`
        : `Paid in Cycle: -₹${paidAmount.toFixed(2)}\n`;
    } else if (paidAmount < -0.005) {
      paymentText = isMarathi
        ? `क्रेडिट वापर (सेटलमेंट): +₹${Math.abs(paidAmount).toFixed(2)}\n`
        : `Credit Used (Settlement): +₹${Math.abs(paidAmount).toFixed(2)}\n`;
    }

    let netPayableText = '';
    if (netVal < -0.005) {
      netPayableText = isMarathi
        ? `*जास्तीचे जमा (क्रेडिट): ₹${Math.abs(netVal).toFixed(2)}*`
        : `*Overpaid (Credit): ₹${Math.abs(netVal).toFixed(2)}*`;
    } else {
      netPayableText = isMarathi
        ? `*एकूण देय रक्कम: ₹${Math.max(0, netVal).toFixed(2)}*`
        : `*Net Payable Dues: ₹${Math.max(0, netVal).toFixed(2)}*`;
    }

    if (isMarathi) {
      const marathiGreeting = localStorage.getItem('whatsapp_greeting_mr') || 'नमस्कार';
      const marathiBizThankYou = localStorage.getItem('whatsapp_thankyou_mr') || 'कृपया थकबाकी जमा करा. धन्यवाद!';

      return `${marathiGreeting} ${bill.customer_name},\n\n` +
        `*${bizName.toUpperCase()} इनव्हॉइस*\n` +
        `---------------------------------\n` +
        `इनव्हॉइस क्र: ${bill.bill_number}\n` +
        `ग्राहक: ${bill.customer_name}\n` +
        `बिलिंग कालावधी: ${bill.from_date} ते ${bill.to_date}\n` +
        `---------------------------------\n` +
        breakdownText +
        `चालू बिल: ₹${displayAmt.toFixed(2)}\n` +
        `मागील थकबाकी: ₹${balanceForward.toFixed(2)}\n` +
        paymentText +
        `---------------------------------\n` +
        netPayableText +
        `\n---------------------------------\n` +
        `${marathiBizThankYou}`;
    }

    return `${bizGreeting} ${bill.customer_name},\n\n` +
      `*${bizName.toUpperCase()} INVOICE*\n` +
      `---------------------------------\n` +
      `Invoice No: ${bill.bill_number}\n` +
      `Customer: ${bill.customer_name}\n` +
      `Billing Cycle: ${bill.from_date} to ${bill.to_date}\n` +
      `---------------------------------\n` +
      breakdownText +
      `Current Bill: ₹${displayAmt.toFixed(2)}\n` +
      `Balance Forward: ₹${balanceForward.toFixed(2)}\n` +
      paymentText +
      `---------------------------------\n` +
      netPayableText +
      `\n---------------------------------\n` +
      `${bizThankYou}`;
  };

  const handleRecordPayment = async () => {
    const amt = roundRupees(Number(payAmt));
    if (!Number.isFinite(amt) || amt <= 0) {
      toast.error('Please enter a valid payment amount greater than ₹0.');
      return;
    }
    const outstanding = Math.max(0, netVal);
    if (outstanding <= 0.005) {
      toast.error('This statement has no outstanding dues to pay.');
      return;
    }
    if (amt > outstanding + 0.005) {
      toast.error(`Payment cannot exceed the outstanding dues of ₹${outstanding.toFixed(2)}.`);
      return;
    }
    if (!payDate || !/^\d{4}-\d{2}-\d{2}$/.test(payDate)) {
      toast.error('Please choose a valid payment date.');
      return;
    }
    if (payDate > toLocalDateString()) {
      toast.error('Payment date cannot be in the future.');
      return;
    }

    setIsSavingPayment(true);
    try {
      await addPayment({
        customerId: bill.customer_id,
        customerName: matchedCust?.name || bill.customer_name,
        amount: amt,
        date: payDate,
        method: payMethod,
      });
      toast.success(`✓ Payment of ₹${amt.toFixed(2)} recorded for ${bill.customer_name}!`, {
        action: {
          label: 'Send Thanks',
          onClick: () => {
            const opened = sendPaymentThanksWhatsApp({
              custName: bill.customer_name,
              phone,
              amount: amt,
              date: payDate,
              method: payMethod,
              lang: billLang,
            });
            if (!opened) {
              toast.error('Add a valid 10-digit mobile number for this customer to send WhatsApp.');
            }
          },
        },
        duration: 10000,
      });
      setPayAmt('');
    } catch (err: any) {
      toast.error(err.message || 'Failed to record payment.');
    } finally {
      setIsSavingPayment(false);
    }
  };

  const handlePrint = () => {
    window.print();
  };

  const handleCopyToClipboard = () => {
    const text = buildTextInvoice();
    navigator.clipboard.writeText(text)
      .then(() => toast.success('Invoice details copied to clipboard!'))
      .catch(() => toast.error('Failed to copy text.'));
  };

  const handleWhatsAppShare = () => {
    const opened = openWhatsApp(phone, buildTextInvoice());
    if (!opened) {
      toast.error('Add a valid 10-digit mobile number for this customer to share on WhatsApp.');
    }
  };

  // Initialize billLang from customer's preference
  useEffect(() => {
    if (matchedCust?.messageLanguage) {
      setBillLang(matchedCust.messageLanguage as 'english' | 'marathi');
    }
  }, [matchedCust]);

  const previewAmt = roundRupees(Number(payAmt) || 0);
  const afterPayment = roundRupees(netVal - previewAmt);

  return (
    <Card className="max-w-2xl mx-auto border border-slate-200 dark:border-slate-800 shadow-xl bg-white dark:bg-slate-900 p-8 space-y-6">

      {/* Invoice Header */}
      <div className="flex justify-between items-start border-b border-slate-100 dark:border-slate-800 pb-6 flex-wrap gap-4">
        <div>
          <div className="flex items-center gap-2 mb-2">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-blue-600 to-emerald-500 flex items-center justify-center text-white font-bold">M</div>
            <span className="font-bold text-slate-800 dark:text-slate-100 tracking-tight">{bizName}</span>
          </div>
          <p className="text-[10px] text-slate-500 dark:text-slate-400">{bizAddress}</p>
        </div>
        <div className="text-right text-xs">
          <h2 className="text-sm font-bold text-slate-800 dark:text-slate-100 uppercase tracking-wide">Invoice Bill</h2>
          <p className="font-semibold text-slate-500 dark:text-slate-400 mt-1">{bill.bill_number}</p>
          <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">Date: {bill.created_at?.slice(0, 10) || toLocalDateString()}</p>
        </div>
      </div>

      {/* Customer summary */}
      <div className="grid grid-cols-2 gap-4 text-xs">
        <div>
          <p className="font-bold text-slate-500 dark:text-slate-400 uppercase text-[9px]">Bill To</p>
          <p className="font-bold text-slate-800 dark:text-slate-100 mt-1">{bill.customer_name}</p>
          <p className="text-slate-500 dark:text-slate-400 mt-0.5">Phone: {phone || 'Not provided'}</p>
        </div>
        <div className="text-right">
          <p className="font-bold text-slate-500 dark:text-slate-400 uppercase text-[9px]">Billing Cycle</p>
          <p className="font-semibold text-slate-800 dark:text-slate-100 mt-1">{bill.from_date} to {bill.to_date}</p>
          <Badge variant={liveStatus === 'paid' ? 'secondary' : 'warning'} className="mt-1">
            {liveStatus}
          </Badge>
        </div>
      </div>

      {/* Deliveries breakdown */}
      <div className="border-t border-slate-100 dark:border-slate-800 pt-6">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-bold uppercase text-[9px]">
              <th className="py-2">Description</th>
              <th className="py-2 text-right">Total Quantity</th>
              <th className="py-2 text-right">Avg Rate</th>
              <th className="py-2 text-right">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-50 dark:divide-slate-800/40">
            {breakdownRows.map(row => (
              <tr key={row.type}>
                <td className="py-3 font-semibold text-slate-700 dark:text-slate-300">{BREAKDOWN_LABELS[row.type].en} Delivery</td>
                <td className="py-3 text-right font-medium text-slate-700 dark:text-slate-300">{formatQty(row.quantity)} L</td>
                <td className="py-3 text-right text-slate-600 dark:text-slate-400">₹{row.rate.toFixed(2)}/L</td>
                <td className="py-3 text-right font-bold text-slate-800 dark:text-slate-100">₹{row.amount.toFixed(2)}</td>
              </tr>
            ))}
            {breakdownRows.length === 0 && (
              <tr>
                <td className="py-3 font-semibold text-slate-700 dark:text-slate-300">Milk Delivery Collection</td>
                <td className="py-3 text-right font-medium text-slate-700 dark:text-slate-300">{formatQty(displayQty)} L</td>
                <td className="py-3 text-right text-slate-600 dark:text-slate-400">₹{avgRate.toFixed(2)}/L</td>
                <td className="py-3 text-right font-bold text-slate-800 dark:text-slate-100">₹{displayAmt.toFixed(2)}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Balance dues sheet */}
      <div className="border-t border-slate-100 dark:border-slate-800 pt-6 flex justify-end">
        <div className="w-64 space-y-2 text-xs">
          <div className="flex justify-between">
            <span className="text-slate-500 dark:text-slate-400">Cycle yield amount</span>
            <span className="font-semibold text-slate-800 dark:text-slate-100 font-medium">₹{displayAmt.toFixed(2)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-500 dark:text-slate-400">Balance dues forward</span>
            <span className="font-semibold text-slate-800 dark:text-slate-100 font-medium">₹{balanceForward.toFixed(2)}</span>
          </div>
          {paidAmount > 0.005 ? (
            <div className="flex justify-between text-emerald-600 dark:text-emerald-450 font-bold">
              <span>Paid in Cycle</span>
              <span>-₹{paidAmount.toFixed(2)}</span>
            </div>
          ) : paidAmount < -0.005 ? (
            <div className="flex justify-between text-rose-600 dark:text-rose-450 font-bold">
              <span>Credit Used (Settlement)</span>
              <span>+₹{Math.abs(paidAmount).toFixed(2)}</span>
            </div>
          ) : null}
          <hr className="border-slate-100 dark:border-slate-800" />
          {netVal < -0.005 ? (
            <div className="flex justify-between text-sm font-extrabold text-emerald-600 dark:text-emerald-450">
              <span>Overpaid (Credit)</span>
              <span>₹{Math.abs(netVal).toFixed(2)}</span>
            </div>
          ) : (
            <div className={`flex justify-between text-sm font-extrabold ${netVal > 0.005 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-450'}`}>
              <span>{netVal > 0.005 ? 'Net Payable dues' : 'Settled'}</span>
              <span>₹{Math.max(0, netVal).toFixed(2)}</span>
            </div>
          )}
        </div>
      </div>

      {/* Inline Record Payment Panel */}
      {hasDues && (
        <div className="border-t border-slate-100 dark:border-slate-800 pt-4 space-y-3 no-print">
          <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wide">Record Payment</p>
          <div className="flex flex-wrap gap-2 items-end">
            <div className="flex-1 min-w-[120px] space-y-1">
              <label className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">Amount (₹)</label>
              <input
                type="number"
                min="0.01"
                step="0.01"
                max={netVal.toFixed(2)}
                placeholder={`Max ₹${netVal.toFixed(2)}`}
                value={payAmt}
                onChange={e => setPayAmt(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800 dark:text-slate-100"
                disabled={isSavingPayment}
              />
            </div>
            <div className="flex-1 min-w-[120px] space-y-1">
              <label className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">Method</label>
              <select
                value={payMethod}
                onChange={e => setPayMethod(e.target.value as any)}
                className="w-full px-3 py-2 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800 dark:text-slate-100"
                disabled={isSavingPayment}
              >
                <option value="cash" className="bg-white dark:bg-slate-800">Cash</option>
                <option value="upi" className="bg-white dark:bg-slate-800">UPI</option>
                <option value="bank_transfer" className="bg-white dark:bg-slate-800">Bank Transfer</option>
              </select>
            </div>
            <div className="flex-1 min-w-[120px] space-y-1">
              <label className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">WhatsApp Language</label>
              <select
                value={billLang}
                onChange={e => setBillLang(e.target.value as 'english' | 'marathi')}
                className="w-full px-3 py-2 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800 dark:text-slate-100"
                disabled={isSavingPayment}
              >
                <option value="english">English</option>
                <option value="marathi">Marathi (मराठी)</option>
              </select>
            </div>
            <div className="flex-1 min-w-[130px] space-y-1">
              <label className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">Payment Date</label>
              <input
                type="date"
                value={payDate}
                max={toLocalDateString()}
                onChange={e => setPayDate(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800 dark:text-slate-100"
                disabled={isSavingPayment}
              />
            </div>
            <button
              onClick={handleRecordPayment}
              disabled={isSavingPayment || !payAmt || !payDate}
              className="px-4 py-2 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              {isSavingPayment ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
              Save Payment
            </button>
          </div>
          {previewAmt > 0 && (
            <div className="text-xs font-semibold text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/50 rounded-xl px-3 py-2">
              After payment: <span className={`font-black ${afterPayment <= 0.005 ? 'text-emerald-600' : 'text-rose-600'}`}>
                {afterPayment <= 0.005 ? `₹${Math.abs(afterPayment).toFixed(2)} Credit` : `₹${afterPayment.toFixed(2)} remaining`}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Footer trigger options bar */}
      <div className="flex justify-between items-center border-t border-slate-100 pt-6 flex-wrap gap-2 text-xs no-print">
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={handlePrint} className="gap-2 border-slate-300 dark:border-slate-700 bg-slate-50 hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-750 dark:text-slate-250 font-bold">
            <Printer className="w-3.5 h-3.5" /> Print
          </Button>
          <Button variant="outline" size="sm" onClick={handleCopyToClipboard} className="gap-2 border-blue-200 dark:border-blue-900/50 bg-blue-50/50 hover:bg-blue-100 dark:bg-blue-950/20 text-blue-600 dark:text-blue-400 font-bold">
            <Clipboard className="w-3.5 h-3.5" /> Copy Text
          </Button>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={handleWhatsAppShare} className="gap-2">
            <Share2 className="w-3.5 h-3.5" /> Share WhatsApp
          </Button>
        </div>
      </div>

    </Card>
  );
};

interface BillGeneratorCardProps {
  onGenerate: (data: { customerId: string; fromDate: string; toDate: string }) => Promise<any>;
  isLoading?: boolean;
}

export const BillGeneratorCard: React.FC<BillGeneratorCardProps> = ({ onGenerate, isLoading = false }) => {
  const customers = useAppStore(state => state.customers);
  const [customerId, setCustomerId] = useState(customers[0]?.id || '');
  const [cycle, setCycle] = useState<'weekly' | '15day' | 'monthly'>('weekly');

  const handleRun = () => {
    if (!customerId) {
      toast.error('Select a customer first.');
      return;
    }
    const today = new Date();
    const toDate = toLocalDateString(today);
    const fromDateObj = new Date(today.getFullYear(), today.getMonth(), today.getDate());

    if (cycle === 'weekly') {
      fromDateObj.setDate(fromDateObj.getDate() - 7);
    } else if (cycle === '15day') {
      fromDateObj.setDate(fromDateObj.getDate() - 15);
    } else {
      fromDateObj.setMonth(fromDateObj.getMonth() - 1);
    }
    const fromDate = toLocalDateString(fromDateObj);

    onGenerate({ customerId, fromDate, toDate });
  };

  return (
    <Card title="Run Billing Calculator" subtitle="Process deliveries log files into cycle invoices">
      <div className="space-y-4 text-xs">
        <div className="space-y-1">
          <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">Target Client</label>
          <select
            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-500 focus:outline-none"
            value={customerId}
            onChange={e => setCustomerId(e.target.value)}
            disabled={isLoading}
          >
            {customers.length === 0 && <option value="">No customers yet</option>}
            {customers.map(c => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">Billing Cycle Interval</label>
          <select
            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-500 focus:outline-none"
            value={cycle}
            onChange={e => setCycle(e.target.value as any)}
            disabled={isLoading}
          >
            <option value="weekly">Weekly Cycle (7 Days)</option>
            <option value="15day">Biweekly Cycle (15 Days)</option>
            <option value="monthly">Monthly Cycle (30 Days)</option>
          </select>
        </div>

        <Button onClick={handleRun} disabled={isLoading || !customerId} className="w-full gap-2 py-2.5 rounded-xl">
          {isLoading && <Loader2 className="w-4.5 h-4.5 animate-spin" />}
          Process Invoice
        </Button>
      </div>
    </Card>
  );
};
