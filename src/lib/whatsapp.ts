import { normalizeWhatsAppPhone } from './utils';

function getStored(key: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  return localStorage.getItem(key) || fallback;
}

/**
 * Open WhatsApp with a pre-filled message. Returns false (and opens nothing)
 * when the phone number is missing or invalid — never falls back to a fake number.
 */
export function openWhatsApp(phone: string | undefined | null, text: string): boolean {
  const normalized = normalizeWhatsAppPhone(phone);
  if (!normalized) return false;
  window.open(
    `https://wa.me/${normalized}?text=${encodeURIComponent(text)}`,
    '_blank',
    'noopener,noreferrer'
  );
  return true;
}

export interface PaymentThanksParams {
  custName: string;
  phone: string | undefined | null;
  amount: number;
  date: string; // YYYY-MM-DD
  method: string;
  lang?: string;
}

export function sendPaymentThanksWhatsApp(params: PaymentThanksParams): boolean {
  const { custName, phone, amount, date, method, lang } = params;
  const isMarathi = (lang || '').toLowerCase() === 'marathi';
  const businessName = getStored('business_name', 'DairyLedger').trim();
  const greeting = isMarathi
    ? getStored('whatsapp_greeting_mr', 'नमस्कार')
    : getStored('whatsapp_greeting', 'Hello');

  const methodLabel =
    method === 'upi'
      ? 'UPI / GPay'
      : method === 'cash'
        ? isMarathi ? 'रोख (Cash)' : 'Cash'
        : isMarathi ? 'बँक ट्रान्सफर' : 'Bank Transfer';

  const formattedDate = (date || '').split('-').reverse().join('-'); // DD-MM-YYYY

  const defaultTemplate = isMarathi
    ? 'आम्हाला तुमची ₹[Amount] ची देय रक्कम [Date] रोजी [Method] द्वारे प्राप्त झाली आहे. पेमेंट केल्याबद्दल धन्यवाद!'
    : 'We have successfully received your payment of ₹[Amount] on [Date] via [Method]. Thank you for the payment!';

  const template = isMarathi
    ? getStored('whatsapp_payment_thanks_mr', defaultTemplate)
    : getStored('whatsapp_payment_thanks', defaultTemplate);

  const bodyText = template
    .replace('[Amount]', amount.toFixed(2))
    .replace('[Date]', formattedDate)
    .replace('[Method]', methodLabel);

  const msg = `${greeting} ${custName},\n\n${bodyText}\n\n*${businessName}*`;
  return openWhatsApp(phone, msg);
}

export interface NoMilkParams {
  custName: string;
  phone: string | undefined | null;
  lang?: string;
}

export function sendNoMilkWhatsApp(params: NoMilkParams): boolean {
  const { custName, phone, lang } = params;
  const isMarathi = (lang || '').toLowerCase() === 'marathi';
  const businessName = getStored('business_name', 'DairyLedger').trim();
  const msgText = isMarathi
    ? getStored('whatsapp_no_milk_mr', 'तुम्ही आज दूध घेतले नाही.')
    : getStored('whatsapp_no_milk', 'You did not take milk today.');
  const greeting = isMarathi
    ? getStored('whatsapp_greeting_mr', 'नमस्कार')
    : getStored('whatsapp_greeting', 'Hello');

  const text = `${greeting} ${custName},\n\n*${businessName}*\n----------------------------------------------\n${msgText}\n----------------------------------------------`;
  return openWhatsApp(phone, text);
}
