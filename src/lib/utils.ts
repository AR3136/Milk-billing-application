import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Merge Tailwind CSS classes with clsx
 * Utility for conditional class names
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Format a number as currency (INR)
 * TODO: Make currency configurable from settings
 */
export function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
  }).format(amount);
}

/**
 * Format a date string for display
 */
export function formatDate(date: string | Date, format?: string): string {
  const d = new Date(date);
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

/**
 * Format quantity with unit
 */
export function formatQuantity(liters: number): string {
  return `${liters.toFixed(1)} L`;
}

/**
 * Format a Date as YYYY-MM-DD using the user's local timezone.
 * Avoids the UTC off-by-one-day issue of toISOString() for users ahead of UTC.
 */
export function toLocalDateString(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Round a number to a fixed number of decimals using decimal (half-up) rounding.
 * Avoids binary floating point surprises such as 1.005 -> 1.00.
 */
export function roundTo(value: number, digits: number): number {
  if (!Number.isFinite(value)) return NaN;
  if (Math.abs(value) < 1e-12) return 0;
  const factor = 10 ** digits;
  const shifted = Number(`${value}e${digits}`);
  if (!Number.isFinite(shifted)) {
    return Math.round(value * factor) / factor;
  }
  return Number(`${Math.round(shifted)}e-${digits}`);
}

/**
 * Round milk quantity (liters) to 3 decimals, matching the precision stored in the DB.
 */
export function roundQuantity(qty: number): number {
  return roundTo(qty, 3);
}

/**
 * Round a rupee value to 2 decimals (paise).
 */
export function roundRupees(amount: number): number {
  return roundTo(amount, 2);
}

/**
 * Normalise an Indian phone number into the digits-only international format
 * accepted by wa.me (e.g. "98765 43210" / "+91 98765 43210" -> "919876543210").
 * Returns '' when the number is missing or not a valid Indian mobile number.
 */
export function normalizeWhatsAppPhone(phone: string | undefined | null): string {
  const digits = (phone ?? '').replace(/\D/g, '');
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return digits;
  if (digits.length === 11 && digits.startsWith('0')) return `91${digits.slice(1)}`;
  if (digits.length === 13 && digits.startsWith('091')) return digits.slice(1);
  return '';
}

/**
 * Truncate a string
 */
export function truncate(str: string, length: number): string {
  if (str.length <= length) return str;
  return str.slice(0, length) + '...';
}
