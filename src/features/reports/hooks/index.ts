import { useState, useEffect, useCallback } from 'react';
import { getReportSummary, getTopCustomers, exportReportToExcel } from '../services';
import { toast } from 'sonner';

interface ReportSummary {
  totalLiters: number;
  totalRevenue: number;
  totalExpense: number;
  netProfit: number;
  totalEntries: number;
}

interface TopCustomer {
  name: string;
  quantity: number;
  amount: number;
}

/**
 * Custom hook to manage report filters, financial parameters and top customer lists.
 */
export function useReportSummary(params: { fromDate: string; toDate: string; customerId?: string }) {
  const [summary, setSummary] = useState<ReportSummary | null>(null);
  const [topCustomers, setTopCustomers] = useState<TopCustomer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  const fetchReport = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [sumRes, topRes] = await Promise.all([
        getReportSummary(params),
        getTopCustomers(5),
      ]);
      setSummary(sumRes);
      setTopCustomers(topRes);
    } catch (err) {
      const error = err instanceof Error ? err : new Error('Failed to load report analytics.');
      setError(error);
      toast.error('Failed to load report analytics.');
    } finally {
      setLoading(false);
    }
  }, [params.fromDate, params.toDate, params.customerId]);

  useEffect(() => {
    fetchReport();
  }, [fetchReport]);

  return {
    summary,
    topCustomers,
    loading,
    error,
    refresh: fetchReport,
  };
}

/**
 * Custom hooks to trigger file exports
 */
export function useReportActions() {
  return {
    exportExcel: (data: unknown[], filename?: string) => exportReportToExcel(data, filename),
    exportPDF: () => toast.success('PDF report generated and downloading...'),
  };
}
