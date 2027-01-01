'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Sidebar } from './Sidebar';
import { BottomNav } from './BottomNav';
import { Header } from './Header';
import { useAppStore } from '@/lib/store';
import { createClient } from '@/lib/supabase/client';

interface LayoutShellProps {
  children: React.ReactNode;
  title?: string;
}

export const DashboardLayoutShell: React.FC<LayoutShellProps> = ({ children, title }) => {
  const router = useRouter();
  const fetchData = useAppStore((state) => state.fetchData);
  const loadCurrentUser = useAppStore((state) => state.loadCurrentUser);
  const clearSession = useAppStore((state) => state.clearSession);
  const isLoading = useAppStore((state) => state.isLoading);
  const [booting, setBooting] = useState(true);

  useEffect(() => {
    let active = true;
    const supabase = createClient();

    const init = async () => {
      try {
        // 1. Require a real Supabase session before loading any business data.
        const { data: { session }, error } = await supabase.auth.getSession();
        if (error || !session) {
          clearSession();
          router.replace('/login');
          return;
        }

        // 2. Resolve the app user (only active accounts may enter).
        const user = await loadCurrentUser();
        if (!user) {
          clearSession();
          router.replace('/login');
          return;
        }

        // 3. Fetch this user's business data.
        await fetchData();
      } catch (err) {
        console.error('Dashboard boot failed:', err);
      } finally {
        if (active) setBooting(false);
      }
    };
    init();

    // React to sign-out / expired sessions happening in this or another tab.
    // Do NOT redirect on TOKEN_REFRESHED without session — that's normal during session restoration on page load.
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        clearSession();
        router.replace('/login');
      }
      // Do NOT redirect on TOKEN_REFRESHED without session — it's normal during session restoration.
      // The initial boot sequence (getSession -> loadCurrentUser -> fetchData) handles missing sessions.
    });

    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex h-screen overflow-hidden bg-[var(--color-background)]">
      <Sidebar />
      <div className="flex-1 flex flex-col overflow-hidden">
        <Header title={title} />
        <main className="flex-1 overflow-y-auto px-3 sm:px-6 md:px-8 py-4 sm:py-6 pb-24 md:pb-8">
          {booting || isLoading ? (
            <div className="flex items-center justify-center h-64">
              <div className="flex flex-col items-center gap-3">
                <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
                <p className="text-sm text-slate-500 dark:text-slate-400">Loading your data...</p>
              </div>
            </div>
          ) : (
            children
          )}
        </main>
      </div>
      <BottomNav />
    </div>
  );
};

export default DashboardLayoutShell;
