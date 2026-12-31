'use client';

import React, { useState, useMemo } from 'react';
import { DashboardLayoutShell } from '@/components/layout';
import { Card, Badge, Button } from '@/components/ui';
import { Receipt, Eye, Calendar, Search, AlertTriangle } from 'lucide-react';
import { useAppStore } from '@/lib/store';
import { BillInvoiceView } from '@/features/billing/components';
import { Bill } from '@/features/billing/types';
import { computeBillSummary } from '@/lib/billing';

export default function BillingPage() {
  const customers = useAppStore((state) => state.customers);
  const milkEntries = useAppStore((state) => state.milkEntries);
  const payments = useAppStore((state) => state.payments);
  const expenses = useAppStore((state) => state.expenses);
  const [selectedBill, setSelectedBill] = useState<Bill | null>(null);
  const [searchQuery, setSearchQuery]   = useState('');

  const filteredCustomers = useMemo(() => {
    return customers.filter(c => 
      c.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (c.phone && c.phone.includes(searchQuery))
    );
  }, [customers, searchQuery]);

  // Set default dates for the current billing cycle (current month)
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(new Date(y, now.getMonth() + 1, 0).getDate()).padStart(2, '0');
  
  const defaultFromDate = `${y}-${m}-01`;
  const defaultToDate = `${y}-${m}-${d}`;

  const [startDate, setStartDate] = useState(defaultFromDate);
  const [endDate, setEndDate] = useState(defaultToDate);

  const dateRangeInvalid = !startDate || !endDate || startDate > endDate;

  // One shared statement calculation for list + invoice preview. Values come from
  // each entry's stored amount (never re-priced at today's rate), and payments /
  // credit settlements are applied on/after the cycle start so a payment made
  // today immediately reflects on the open statement.
  const computeBillingInfo = (cust: any) => {
    const summary = computeBillSummary({
      customerId: cust.id,
      fromDate: startDate,
      toDate: endDate,
      entries: milkEntries,
      payments,
      expenses,
    });
    return {
      totalQuantity: summary.cycleSummary.totalQuantity,
      cycleTotalAmount: summary.cycleSummary.totalAmount,
      cyclePayments: summary.cyclePaymentsNet,
      balanceForward: summary.balanceForward,
      netPayable: summary.netPayable,
    };
  };

  const handleAction = (cust: any, idx: number) => {
    if (dateRangeInvalid) return;
    const info = computeBillingInfo(cust);

    const dynamicBill: Bill = {
      id: cust.id,
      bill_number: `INV-${startDate.slice(0, 7)}-${String(idx + 1).padStart(3, '0')}`,
      customer_id: cust.id,
      customer_name: cust.name,
      from_date: startDate,
      to_date: endDate,
      total_quantity: info.totalQuantity,
      total_amount: info.cycleTotalAmount,
      paid_amount: info.cyclePayments,
      balance: cust.balance,
      balance_forward: info.balanceForward,
      net_payable: info.netPayable,
      status: info.netPayable > 0.005 ? 'overdue' : 'paid',
      created_at: new Date().toISOString(),
    };

    setSelectedBill(dynamicBill);
  };

  const getFormattedRange = () => {
    if (dateRangeInvalid) return 'Invalid date range';
    try {
      const s = new Date(startDate + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
      const e = new Date(endDate + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
      return `${s} - ${e}`;
    } catch {
      return `${startDate} - ${endDate}`;
    }
  };

  return (
    <DashboardLayoutShell title="Invoices & Billing">
      <div className="space-y-6">
        
        {/* Billing Cycle Range Controls */}
        <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-100 dark:border-slate-800/80 flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div className="space-y-1">
              <label className="font-semibold text-slate-500">Cycle Start Date</label>
              <input
                type="date"
                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                value={startDate}
                onChange={e => setStartDate(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <label className="font-semibold text-slate-500">Cycle End Date</label>
              <input
                type="date"
                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                value={endDate}
                onChange={e => setEndDate(e.target.value)}
              />
            </div>
          </div>
          <div className="text-xs text-slate-400 font-medium">
            Active Cycle Period: <span className={`font-bold ${dateRangeInvalid ? 'text-rose-600 dark:text-rose-400' : 'text-blue-600 dark:text-blue-400'}`}>{getFormattedRange()}</span>
          </div>
        </div>
        {dateRangeInvalid && (
          <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-900/50 text-rose-700 dark:text-rose-400 text-xs font-semibold">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            Cycle start date must be on or before the end date. Statements are paused until the range is fixed.
          </div>
        )}

        {/* Invoice Grid */}
        <Card title="Active Billing Invoices" subtitle="Invoice cycles and current outstanding balances">
          <div className="mb-4 relative">
            <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400 dark:text-slate-500" />
            <input
              type="text"
              placeholder="Search client by name or phone..."
              className="w-full pl-9 pr-4 py-2 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/80 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800 dark:text-slate-100"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
            />
          </div>

          <div className="overflow-x-auto w-full border border-slate-100 dark:border-slate-800 rounded-2xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-100 dark:border-slate-800 text-slate-500 dark:text-slate-400 uppercase font-semibold">
                  <th className="py-3.5 px-5">Client Name</th>
                  <th className="py-3.5 px-5">Status</th>
                  <th className="py-3.5 px-5 text-right">Dues Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50 dark:divide-slate-800/50">
                {filteredCustomers.length > 0 ? (
                  filteredCustomers.map((cust, idx) => {
                    const billInfo = computeBillingInfo(cust);
                    const net = billInfo.netPayable;
                    const hasDues = net > 0.005;
                    const hasCredit = net < -0.005;
                    return (
                      <tr 
                        key={cust.id} 
                        onClick={() => handleAction(cust, idx)}
                        className={`transition-colors ${
                          dateRangeInvalid
                            ? 'opacity-50 cursor-not-allowed'
                            : 'hover:bg-slate-50/70 dark:hover:bg-slate-900/40 cursor-pointer'
                        }`}
                      >
                        <td className="py-4 px-5 font-bold text-slate-850 dark:text-slate-200">
                          {cust.name}
                        </td>
                        <td className="py-4 px-5">
                          {hasDues ? (
                            <span className="inline-flex items-center gap-1 text-rose-600 font-medium bg-rose-50 dark:bg-rose-950/20 px-2 py-0.5 rounded-md text-[10px]">
                              Pending
                            </span>
                          ) : hasCredit ? (
                            <span className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 font-medium bg-blue-50 dark:bg-blue-950/20 px-2 py-0.5 rounded-md text-[10px]">
                              Credit
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-emerald-600 font-medium bg-emerald-50 dark:bg-emerald-950/20 px-2 py-0.5 rounded-md text-[10px]">
                              Settled
                            </span>
                          )}
                        </td>
                        <td className={`py-4 px-5 text-right font-black ${hasCredit ? 'text-blue-600 dark:text-blue-400' : 'text-slate-800 dark:text-slate-100'}`}>
                          {hasCredit ? `-₹${Math.abs(net).toFixed(2)}` : `₹${net.toFixed(2)}`}
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={3} className="py-8 text-center text-slate-500">
                      No clients match your search query.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>

        {/* Invoice Modal Overlay */}
        {selectedBill && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm overflow-y-auto">
            <div className="relative w-full max-w-2xl bg-white dark:bg-slate-800 rounded-2xl shadow-2xl p-1 print-area">
              <button 
                onClick={() => setSelectedBill(null)}
                className="absolute top-4 right-4 text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 font-bold text-lg p-2 z-10 no-print"
                aria-label="Close Preview"
              >
                ✕
              </button>
              <div className="max-h-[90vh] overflow-y-auto">
                <BillInvoiceView bill={selectedBill} onClose={() => setSelectedBill(null)} />
              </div>
            </div>
          </div>
        )}

      </div>
    </DashboardLayoutShell>
  );
}
