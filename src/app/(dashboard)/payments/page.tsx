'use client';

import React, { useState, useEffect } from 'react';
import { DashboardLayoutShell } from '@/components/layout';
import { Card, Button, Input } from '@/components/ui';
import { CreditCard, AlertCircle, MessageSquare, Trash2 } from 'lucide-react';
import { useAppStore } from '@/lib/store';
import { roundRupees, toLocalDateString } from '@/lib/utils';
import { sendPaymentThanksWhatsApp } from '@/lib/whatsapp';
import { toast } from 'sonner';

export default function PaymentsPage() {
  const customers = useAppStore((state) => state.customers);
  const payments = useAppStore((state) => state.payments);
  const addPayment = useAppStore((state) => state.addPayment);
  const deletePayment = useAppStore((state) => state.deletePayment);

  const today = toLocalDateString();
  const [customerId, setCustomerId] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(today);
  const [method, setMethod] = useState<'cash' | 'upi' | 'bank_transfer'>('upi');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (customers.length > 0 && !customerId) {
      setCustomerId(customers[0].id);
    }
  }, [customers, customerId]);

  const sendThanksWhatsApp = (custName: string, phone: string | undefined, amt: number, pDate: string, pMethod: string, lang: string) => {
    const opened = sendPaymentThanksWhatsApp({ custName, phone, amount: amt, date: pDate, method: pMethod, lang });
    if (!opened) {
      toast.error('Add a valid 10-digit mobile number for this customer to send WhatsApp.');
    }
  };

  const handlePay = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = roundRupees(Number(amount));
    if (!customerId || !Number.isFinite(amt) || amt <= 0) {
      toast.error('Please select a customer and enter a valid amount greater than ₹0.');
      return;
    }
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      toast.error('Please choose a valid payment date.');
      return;
    }
    if (date > today) {
      toast.error('Payment date cannot be in the future.');
      return;
    }
    const selectedCust = customers.find(c => c.id === customerId);
    if (!selectedCust) return;

    setIsSaving(true);
    try {
      await addPayment({
        customerId,
        customerName: selectedCust.name,
        amount: amt,
        date,
        method,
      });
      toast.success(`✓ Payment of ₹${amt.toFixed(2)} recorded for ${selectedCust.name}`, {
        action: {
          label: 'Send Thanks',
          onClick: () => sendThanksWhatsApp(selectedCust.name, selectedCust.phone, amt, date, method, selectedCust.messageLanguage || 'english')
        },
        duration: 10000
      });
      setAmount('');
    } catch (err: any) {
      toast.error(err.message || 'Failed to save payment. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <DashboardLayoutShell title="Payments Logbook">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

        {/* Record payment form */}
        <div>
          <Card title="Collect Payment" subtitle="Record a customer payment">
            {customers.length === 0 ? (
              <div className="flex flex-col items-center gap-3 py-8 text-center">
                <AlertCircle className="w-8 h-8 text-amber-400" />
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  No customers yet.<br />
                  <span className="font-semibold text-blue-600">Add a customer first.</span>
                </p>
              </div>
            ) : (
              <form onSubmit={handlePay} className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-600 dark:text-slate-400">Customer</label>
                  <select
                    className="w-full px-3 py-2.5 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800 dark:text-slate-100"
                    value={customerId}
                    onChange={e => setCustomerId(e.target.value)}
                    disabled={isSaving}
                    required
                  >
                    <option value="">— Select customer —</option>
                    {customers.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.name} — Due: ₹{c.balance.toFixed(2)}
                      </option>
                    ))}
                  </select>
                </div>

                <Input
                  label="Amount (₹)"
                  type="number"
                  min="0.01"
                  step="0.01"
                  placeholder="e.g. 500"
                  value={amount}
                  onChange={e => setAmount(e.target.value)}
                  required
                  disabled={isSaving}
                />

                <Input
                  label="Payment Date"
                  type="date"
                  value={date}
                  max={today}
                  onChange={e => setDate(e.target.value)}
                  disabled={isSaving}
                />

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-600 dark:text-slate-400">Payment Method</label>
                  <select
                    className="w-full px-3 py-2.5 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800 dark:text-slate-100"
                    value={method}
                    onChange={e => setMethod(e.target.value as any)}
                    disabled={isSaving}
                  >
                    <option value="upi">UPI / GPay</option>
                    <option value="cash">Cash</option>
                    <option value="bank_transfer">Bank Transfer</option>
                  </select>
                </div>

                <Button type="submit" className="w-full gap-2 mt-2" disabled={isSaving || !customerId}>
                  <CreditCard className="w-4 h-4" />
                  {isSaving ? 'Saving...' : 'Record Payment'}
                </Button>
              </form>
            )}
          </Card>
        </div>

        {/* Payments history */}
        <div className="lg:col-span-2">
          <Card title="Payment History" subtitle={`${payments.length} payment${payments.length !== 1 ? 's' : ''} recorded`}>
            {payments.length === 0 ? (
              <div className="py-12 text-center">
                <CreditCard className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
                <p className="text-sm text-slate-400 dark:text-slate-500">No payments recorded yet.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 dark:border-slate-800 text-slate-500 dark:text-slate-400 uppercase font-semibold">
                      <th className="py-3 px-4">Date</th>
                      <th className="py-3 px-4">Customer</th>
                      <th className="py-3 px-4">Method</th>
                      <th className="py-3 px-4 text-right">Amount</th>
                      <th className="py-3 px-4 text-right w-24">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50 dark:divide-slate-800/50">
                    {payments.map(p => {
                      const cust = customers.find(c => c.id === p.customerId);
                      return (
                        <tr key={p.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-900/30 transition-colors">
                          <td className="py-3.5 px-4 text-slate-500 dark:text-slate-400">{p.date}</td>
                          <td className="py-3.5 px-4 font-semibold text-slate-800 dark:text-slate-200">{p.customerName}</td>
                          <td className="py-3.5 px-4 capitalize text-slate-500 dark:text-slate-400">{p.method.replace('_', ' ')}</td>
                          <td className="py-3.5 px-4 text-right font-bold text-emerald-600 dark:text-emerald-400">₹{p.amount.toFixed(2)}</td>
                          <td className="py-3.5 px-4 text-right">
                            <div className="flex justify-end gap-1.5">
                              {cust?.phone && (
                                <button
                                  onClick={() => sendThanksWhatsApp(p.customerName, cust?.phone, p.amount, p.date, p.method, cust?.messageLanguage || 'english')}
                                  className="text-emerald-600 hover:text-emerald-700 dark:text-emerald-450 dark:hover:text-emerald-350 p-1 hover:bg-slate-50 dark:hover:bg-slate-800/60 rounded-md transition-colors"
                                  title="Send Thanks via WhatsApp"
                                >
                                  <MessageSquare className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button
                                onClick={async () => {
                                  if (confirm(`Are you sure you want to delete this payment of ₹${p.amount.toFixed(2)} for ${p.customerName}?`)) {
                                    try {
                                      await deletePayment(p.id);
                                      toast.success('✓ Payment deleted successfully.');
                                    } catch (err: any) {
                                      toast.error(err.message || 'Failed to delete payment.');
                                    }
                                  }
                                }}
                                className="text-rose-600 hover:text-rose-700 dark:text-rose-455 dark:hover:text-rose-355 p-1 hover:bg-slate-50 dark:hover:bg-slate-800/60 rounded-md transition-colors"
                                title="Delete Payment"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>

      </div>
    </DashboardLayoutShell>
  );
}
