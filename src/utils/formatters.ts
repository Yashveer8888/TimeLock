import type {
  BedtimeConfig,
  DayOfWeek,
  StudyScheduleRule,
} from '../types/timelock';

export function formatDurationMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;

  if (hours > 0) {
    return `${hours}h ${mins}m`;
  }
  if (mins > 0) {
    return `${mins}m`;
  }
  return `${secs}s`;
}

export function formatMinutesCompact(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const hrs = Math.floor(safe / 60);
  const mins = safe % 60;
  if (hrs === 0) {
    return `${mins}m`;
  }
  if (mins === 0) {
    return `${hrs}h`;
  }
  return `${hrs}h ${mins}m`;
}

export function formatCountdownClock(msRemaining: number): string {
  const totalSec = Math.max(0, Math.floor(msRemaining / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => n.toString().padStart(2, '0');
  if (hours > 0) {
    return `${pad(hours)}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

export function formatTime24to12(hour: number, minute: number): string {
  const period = hour >= 12 ? 'PM' : 'AM';
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}:${minute.toString().padStart(2, '0')} ${period}`;
}

export function formatTimestampClock(timestampMs: number): string {
  if (!timestampMs) {
    return '--:--';
  }
  const d = new Date(timestampMs);
  return formatTime24to12(d.getHours(), d.getMinutes());
}

export function formatExamDaysLeft(targetEpochMs: number): string {
  if (!targetEpochMs || targetEpochMs <= 0) {
    return 'Not set';
  }
  const diff = targetEpochMs - Date.now();
  if (diff <= 0) {
    return 'Goal day reached';
  }
  const days = Math.ceil(diff / 86_400_000);
  return days === 1 ? '1 day left' : `${days} days left`;
}

export const DAY_LABELS: Record<DayOfWeek, string> = {
  1: 'Sun',
  2: 'Mon',
  3: 'Tue',
  4: 'Wed',
  5: 'Thu',
  6: 'Fri',
  7: 'Sat',
};

export function formatDaysOfWeek(days: DayOfWeek[]): string {
  if (days.length === 7) {
    return 'Every day';
  }
  const sorted = [...days].sort((a, b) => a - b);
  return sorted.map(d => DAY_LABELS[d]).join(' • ');
}

export function generateRandomChallengePhrase(length = 24): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let result = '';
  for (let i = 0; i < length; i++) {
    if (i > 0 && i % 6 === 0) {
      result += '-';
    }
    result += chars[Math.floor(Math.random() * chars.length)];
  }
  return result;
}

export function formatMinutesToHHMM(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(24 * 60, Math.round(totalMinutes)));
  const hrs = Math.floor(clamped / 60);
  const mins = clamped % 60;
  return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}`;
}

export function parseHHMMToMinutes(raw: string): number | null {
  const trimmed = raw.trim();
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(trimmed);
  if (!match) {
    return null;
  }
  const hrs = Number(match[1]);
  const mins = Number(match[2]);
  if (!Number.isFinite(hrs) || !Number.isFinite(mins)) {
    return null;
  }
  const total = hrs * 60 + mins;
  if (total < 1 || total > 24 * 60) {
    return null;
  }
  return total;
}

export function toLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = (date.getMonth() + 1).toString().padStart(2, '0');
  const d = date.getDate().toString().padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatDateHeader(date: Date): string {
  const todayKey = toLocalDateKey(new Date());
  const targetKey = toLocalDateKey(date);
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayKey = toLocalDateKey(yesterday);
  const shortLabel = date.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  if (targetKey === todayKey) {
    return `Today • ${shortLabel}`;
  }
  if (targetKey === yesterdayKey) {
    return `Yesterday • ${shortLabel}`;
  }
  return shortLabel;
}

export function formatClockHHMM24(hour: number, minute: number): string {
  const h = Math.max(0, Math.min(23, Math.floor(hour)));
  const m = Math.max(0, Math.min(59, Math.floor(minute)));
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
}

export function parseClockHHMM24(
  raw: string,
): { hour: number; minute: number } | null {
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(raw.trim());
  if (!match) {
    return null;
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  return { hour, minute };
}

export function isScheduleActiveNow(
  sched: StudyScheduleRule,
  nowMs = Date.now(),
): boolean {
  if (!sched.enabled || sched.daysOfWeek.length === 0) {
    return false;
  }
  const now = new Date(nowMs);
  const dayOfWeek = (now.getDay() + 1) as DayOfWeek;
  const prevDayOfWeek = (dayOfWeek === 1 ? 7 : dayOfWeek - 1) as DayOfWeek;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const startMin = sched.startHour * 60 + sched.startMinute;
  const endMin = sched.endHour * 60 + sched.endMinute;

  if (startMin === endMin) {
    return sched.daysOfWeek.includes(dayOfWeek);
  }
  if (startMin < endMin) {
    return (
      sched.daysOfWeek.includes(dayOfWeek) &&
      nowMin >= startMin &&
      nowMin < endMin
    );
  }
  return (
    (sched.daysOfWeek.includes(dayOfWeek) && nowMin >= startMin) ||
    (sched.daysOfWeek.includes(prevDayOfWeek) && nowMin < endMin)
  );
}

export function isSundayPre4AmWindow(nowMs = Date.now()): boolean {
  const d = new Date(nowMs);
  return d.getDay() === 0 && d.getHours() < 4;
}

export function formatNextSundayUnlockCountdown(nowMs = Date.now()): string {
  const now = new Date(nowMs);
  if (isSundayPre4AmWindow(nowMs)) {
    const end = new Date(nowMs);
    end.setHours(4, 0, 0, 0);
    const minsLeft = Math.max(1, Math.ceil((end.getTime() - nowMs) / 60_000));
    const hrs = Math.floor(minsLeft / 60);
    const remMins = minsLeft % 60;
    return hrs > 0
      ? `Open now (closes in ${hrs}h ${remMins}m at 4:00 AM)`
      : `Open now (closes in ${remMins}m at 4:00 AM)`;
  }

  const nextSun = new Date(nowMs);
  const daysAhead = now.getDay() === 0 ? 7 : 7 - now.getDay();
  nextSun.setDate(now.getDate() + daysAhead);
  nextSun.setHours(0, 0, 0, 0);
  const diffHours = Math.max(1, Math.ceil((nextSun.getTime() - nowMs) / 3_600_000));
  const days = Math.floor(diffHours / 24);
  const hrs = diffHours % 24;
  return days > 0
    ? `Locked until Sun 12:00 AM – 4:00 AM (in ${days}d ${hrs}h)`
    : `Locked until Sun 12:00 AM – 4:00 AM (in ${hrs}h)`;
}

export function isBedtimeWindowActiveNow(
  bedtime: BedtimeConfig,
  nowMs = Date.now(),
): boolean {
  if (!bedtime.enabled) {
    return false;
  }
  const now = new Date(nowMs);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const sleepMin =
    (bedtime.sleepHour * 60 +
      bedtime.sleepMinute -
      bedtime.windDownMinutesBeforeSleep +
      1440) %
    1440;
  const wakeMin =
    (bedtime.wakeHour * 60 +
      bedtime.wakeMinute +
      bedtime.windUpMinutesAfterWake) %
    1440;

  if (sleepMin <= wakeMin) {
    return nowMin >= sleepMin && nowMin < wakeMin;
  }
  return nowMin >= sleepMin || nowMin < wakeMin;
}
