import 'server-only';
import { getPeriodRecord, getSnapshotByPeriod } from '@pmg/db';
import { fmtMonthYear, getSASTParts } from '@/lib/format';

function isRecordClosedOrLocked(status?: string | null): boolean {
  return status === 'closed' || status === 'locked';
}

export async function getMinAllowedDate(): Promise<string> {
  const { year, month, day } = getSASTParts();

  const currentMonthStart = `${year}-${String(month + 1).padStart(2, '0')}-01`;

  if (day > 5) return currentMonthStart;

  const prevDate = new Date(year, month - 1, 1);
  const prevPeriod = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}`;
  const [snapshot, periodRecord] = await Promise.all([
    getSnapshotByPeriod(prevPeriod),
    getPeriodRecord(prevPeriod),
  ]);

  if (snapshot || isRecordClosedOrLocked(periodRecord?.status)) return currentMonthStart;

  return `${prevPeriod}-01`;
}

export async function isPeriodClosed(date: string): Promise<boolean> {
  const period = date.slice(0, 7);
  const { year, month, day } = getSASTParts();
  const currentPeriod = `${year}-${String(month + 1).padStart(2, '0')}`;

  // Future periods are always open
  if (period > currentPeriod) return false;

  if (period === currentPeriod) {
    const periodRecord = await getPeriodRecord(period);
    return isRecordClosedOrLocked(periodRecord?.status);
  }

  const prevDate = new Date(year, month - 1, 1);
  const prevPeriod = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}`;

  if (period < prevPeriod) return true;

  const [snapshot, periodRecord] = await Promise.all([
    getSnapshotByPeriod(period),
    getPeriodRecord(period),
  ]);
  if (snapshot || isRecordClosedOrLocked(periodRecord?.status)) return true;

  if (day > 5) return true;

  return false;
}

export function getMinDateErrorMessage(minDate: string): string {
  const label = fmtMonthYear(minDate);
  return `Date must be ${label} or later - this financial period is closed.`;
}

export async function getClosedPeriodsFromDates(dates: string[]): Promise<string[]> {
  const uniquePeriods = [...new Set(dates.map((d) => d.slice(0, 7)))];

  const results = await Promise.all(
    uniquePeriods.map(async (period) => ({
      period,
      closed: await isPeriodClosed(period + '-01'),
    })),
  );

  return results.filter((r) => r.closed).map((r) => r.period);
}
