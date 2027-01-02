/** Langganan dimatikan (gratis, donasi sukarela) kecuali SUBSCRIPTION_ENABLED=true */
export const subscriptionEnabled = () => process.env.SUBSCRIPTION_ENABLED === 'true';

/** Rupiah per periode */
export const PRICE = 10_000;
export const PERIOD_DAYS = 30;
export const TRIAL_DAYS = 30;

const DAY_MS = 24 * 60 * 60_000;

export const addDays = (from: Date, days: number) => new Date(from.getTime() + days * DAY_MS);

export const trialEnd = () => addDays(new Date(), TRIAL_DAYS);

/** Bayar lebih awal tidak memotong sisa masa aktif */
export const extend = (activeUntil: Date) =>
  addDays(activeUntil > new Date() ? activeUntil : new Date(), PERIOD_DAYS);
