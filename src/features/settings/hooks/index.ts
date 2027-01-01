import { useState, useEffect, useCallback } from 'react';
import { toast } from 'sonner';
import { getSettings, saveSettings, downloadDatabaseBackup } from '../services';
import { AppSettings } from '../types';

/**
 * Custom hook to retrieve app configurations
 */
export function useAppSettings() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  const fetchSettings = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getSettings();
      setSettings(res);
    } catch (err) {
      const error = err instanceof Error ? err : new Error('Failed to load settings.');
      setError(error);
      toast.error('Failed to load settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSettings();
  }, [fetchSettings]);

  return {
    settings,
    loading,
    error,
    refresh: fetchSettings,
  };
}

/**
 * Custom hooks to handle updates and backups
 */
export function useSettingsActions() {
  const [isMutating, setIsMutating] = useState(false);

  const performAction = async (action: () => Promise<unknown>, successMsg: string) => {
    setIsMutating(true);
    try {
      const res = await action();
      toast.success(successMsg);
      return res;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Operation failed.';
      toast.error(message);
      throw err;
    } finally {
      setIsMutating(false);
    }
  };

  return {
    isMutating,
    saveSettings: (settings: Partial<AppSettings>) =>
      performAction(() => saveSettings(settings), 'Settings updated successfully.'),
    triggerBackup: () =>
      performAction(() => downloadDatabaseBackup(), 'Database backup generated and downloading...'),
  };
}
