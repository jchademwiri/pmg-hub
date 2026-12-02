export type RecurringFrequency = 'monthly' | 'quarterly' | 'semi_annually' | 'annually';

export const FREQUENCY_MONTHS: Record<RecurringFrequency, number> = {
  monthly: 1,
  quarterly: 3,
  semi_annually: 6,
  annually: 12,
};

/**
 * Advances an ISO date string (`YYYY-MM-DD`) by the configured recurring
 * frequency while clamping the target day of month to the month's length.
 */
export function advanceNextRunDate(
  dateStr: string,
  cycleDay = 26,
  frequency: RecurringFrequency = 'monthly',
): string {
  const [y, m] = dateStr.split('-').map(Number);
  const stepMonths = FREQUENCY_MONTHS[frequency] ?? 1;
  const totalMonths = y! * 12 + (m! - 1) + stepMonths;
  const nextYear = Math.floor(totalMonths / 12);
  const nextMonth = totalMonths % 12; // 0-11
  const maxDays = new Date(Date.UTC(nextYear, nextMonth + 1, 0)).getUTCDate();
  const safeDay = Math.min(Math.max(1, cycleDay), maxDays);
  const d = new Date(Date.UTC(nextYear, nextMonth, safeDay));
  return d.toISOString().slice(0, 10);
}
