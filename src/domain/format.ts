/**
 * Every number, time and date the UI shows goes through these (design_handoff §10.2).
 * Negative numbers use the true minus sign (U+2212) and ranges use an en dash (U+2013).
 */
import { DEFAULT_TZ, MINUTES_PER_DAY, dayParts, daysBetween, logicalDayOf, weekdayIndex, zonedParts } from './day';
import type { Instant, KcalRange, LogicalDay, Macros } from './types';

const MINUS = '−';
const EN_DASH = '–';
const PLACEHOLDER = '—';

const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
// Fixed English labels: ICU prints "Sept" for en-GB, the design uses "Sep".
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;

const groupedInt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const money = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Avoids "-0" leaking into the UI after rounding. */
function noNegativeZero(n: number): number {
  return n === 0 ? 0 : n;
}

export function roundTo10(n: number): number {
  return noNegativeZero(Math.round(n / 10) * 10);
}

export function roundTo5(n: number): number {
  return noNegativeZero(Math.round(n / 5) * 5);
}

function signOf(rounded: number, n: number): '' | '+' | typeof MINUS {
  if (rounded === 0) return '';
  return n < 0 ? MINUS : '+';
}

/** 1800 → '1,800'; −120 → '−120'. */
export function fmtInt(n: number): string {
  if (!Number.isFinite(n)) return PLACEHOLDER;
  const rounded = Math.round(Math.abs(n));
  return `${rounded !== 0 && n < 0 ? MINUS : ''}${groupedInt.format(rounded)}`;
}

/** 650 → '+650'; −120 → '−120'; 0 → '0'. */
export function fmtSigned(n: number): string {
  if (!Number.isFinite(n)) return PLACEHOLDER;
  const rounded = Math.round(Math.abs(n));
  return `${signOf(rounded, n)}${groupedInt.format(rounded)}`;
}

/** An item quantity: 2 → '×2'; 0.5 → '×0.5'; 1.25 → '×1.3'. */
export function fmtQuantity(n: number): string {
  return `×${Number.isInteger(n) ? fmtInt(n) : String(Math.round(n * 10) / 10)}`;
}

export function fmtKcal(n: number): string {
  return `${fmtInt(n)} kcal`;
}

/** 560 → '~560'. Round estimates with roundTo10 first where the copy calls for it. */
export function fmtApprox(n: number): string {
  return `~${fmtInt(n)}`;
}

/** {low: 750, high: 1010} → '750–1,010'. */
export function fmtRange(range: KcalRange): string {
  return `${fmtInt(range.low)}${EN_DASH}${fmtInt(range.high)}`;
}

/** 42 → '42g'. */
export function fmtGrams(n: number): string {
  return `${fmtInt(n)}g`;
}

/** "12g protein · 40g carbs · 8g fat". */
export function fmtMacros(m: Pick<Macros, 'proteinG' | 'carbsG' | 'fatG'>): string {
  return `${fmtGrams(m.proteinG)} protein · ${fmtGrams(m.carbsG)} carbs · ${fmtGrams(m.fatG)} fat`;
}

function fmtOneDecimal(n: number, signed: boolean): string {
  if (!Number.isFinite(n)) return PLACEHOLDER;
  const tenths = Math.round(Math.abs(n) * 10);
  const sign = signOf(tenths, n);
  const text = (tenths / 10).toFixed(1);
  if (sign === MINUS) return `${MINUS}${text}`;
  return signed ? `${sign}${text}` : text;
}

/** 77.9 → '77.9 kg'. */
export function fmtKg(kg: number): string {
  return `${fmtOneDecimal(kg, false)} kg`;
}

/** −0.4 → '−0.4 kg'; 0.3 → '+0.3 kg'. */
export function fmtKgDelta(kg: number): string {
  return `${fmtOneDecimal(kg, true)} kg`;
}

/**
 * Paces and trend rates to the nearest 0.05 kg, where fmtKg's one decimal would turn the
 * design's "0.25 kg a week" into "0.3": 0.2348 → '0.25 kg', 0.5 → '0.5 kg', 0.75 → '0.75 kg',
 * −0.25 → '−0.25 kg', 1 → '1 kg', 0.01 → '0 kg'.
 */
export function fmtKgRate(kg: number): string {
  if (!Number.isFinite(kg)) return `${PLACEHOLDER} kg`;
  const rounded = noNegativeZero(Math.round(kg * 20) / 20);
  return `${rounded < 0 ? MINUS : ''}${String(Math.abs(rounded))} kg`;
}

/** 9.5 → 'RM 9.50'. */
export function fmtRm(rm: number): string {
  if (!Number.isFinite(rm)) return `RM ${PLACEHOLDER}`;
  const cents = Math.round(Math.abs(rm) * 100);
  const text = money.format(cents / 100);
  return cents !== 0 && rm < 0 ? `${MINUS}RM ${text}` : `RM ${text}`;
}

/**
 * Minutes after midnight as a 12-hour clock: 640 → '10:40am', 1150 → '7:10pm', 5 → '12:05am'.
 * `compact` drops ':00' on the hour ('9pm', '5am') for captions and "usually around" copy.
 */
export function fmtClock(minutesAfterMidnight: number, opts: { compact?: boolean } = {}): string {
  const total = ((Math.round(minutesAfterMidnight) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const hour = Math.floor(total / 60);
  const minute = total % 60;
  const suffix = hour < 12 ? 'am' : 'pm';
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  if (opts.compact && minute === 0) return `${hour12}${suffix}`;
  return `${hour12}:${String(minute).padStart(2, '0')}${suffix}`;
}

/** The wall-clock time of an instant in `tz`: '10:40am', '7:10pm', '12:05am'. */
export function fmtTime(at: Instant | Date, tz: string = DEFAULT_TZ): string {
  const p = zonedParts(at, tz);
  return fmtClock(p.hour * 60 + p.minute);
}

function monthShort(month: number): string {
  return MONTH_SHORT[month - 1] ?? '';
}

/** '2026-10-16' → 'Fri'. */
export function fmtWeekday(day: LogicalDay): string {
  return WEEKDAY_SHORT[weekdayIndex(day)] ?? '';
}

/** '2026-10-16' → 'F'. */
export function fmtDayLetter(day: LogicalDay): string {
  return fmtWeekday(day).charAt(0);
}

/** '2026-10-16' → 'Fri 16 Oct'. */
export function fmtDayShort(day: LogicalDay): string {
  const p = dayParts(day);
  return `${fmtWeekday(day)} ${p.day} ${monthShort(p.month)}`;
}

/** '2026-10-16' → '16 Oct 2026': no weekday, with the year, for things that can be over a year old. */
export function fmtDateYear(day: LogicalDay): string {
  const p = dayParts(day);
  return `${p.day} ${monthShort(p.month)} ${p.year}`;
}

/** '2027-01-15' → 'mid-Jan': a third of a month, for dates that are only an estimate. */
function monthPart(day: LogicalDay): string {
  const p = dayParts(day);
  const month = monthShort(p.month);
  return p.day <= 10 ? `early ${month}` : p.day <= 20 ? `mid-${month}` : `late ${month}`;
}

/** '2027-01-15' → 'mid-Jan 2027'. */
export function fmtRoughDay(day: LogicalDay): string {
  return `${monthPart(day)} ${dayParts(day).year}`;
}

/** 'mid-Jan to late Feb 2027'; across years 'late Dec 2026 to mid-Jan 2027'; one part when both ends share it. */
export function fmtRoughRange(from: LogicalDay, to: LogicalDay): string {
  const end = fmtRoughDay(to);
  if (fmtRoughDay(from) === end) return end;
  return `${dayParts(from).year === dayParts(to).year ? monthPart(from) : fmtRoughDay(from)} to ${end}`;
}

/** Whole days since: 0 → 'today', 1 → 'yesterday', 41 → '41 days ago'. */
export function ageText(days: number): string {
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${fmtInt(days)} days ago`;
}

/** '2026-10-12', '2026-10-18' → '12–18 Oct'; across months '28 Sep–4 Oct'. */
export function fmtDayRange(start: LogicalDay, end: LogicalDay): string {
  const a = dayParts(start);
  const b = dayParts(end);
  if (a.year === b.year && a.month === b.month) {
    return `${a.day}${EN_DASH}${b.day} ${monthShort(b.month)}`;
  }
  return `${a.day} ${monthShort(a.month)}${EN_DASH}${b.day} ${monthShort(b.month)}`;
}

/**
 * How long ago `thenMs` was, for "Last synced …": 'just now' (under a minute, or a little ahead of
 * `nowMs`), '5 min ago' (under an hour), 'at 9:40pm' (earlier today), 'yesterday at 9:40pm', else
 * 'on Fri 16 Oct'. Both times are on the real clock (Date.now(), never the demo one), and days are
 * calendar days in `tz`: the rollover hour is for meals, not for this.
 */
export function fmtAgo(thenMs: number, nowMs: number, tz: string = DEFAULT_TZ): string {
  if (!Number.isFinite(thenMs) || !Number.isFinite(nowMs)) return PLACEHOLDER;
  const elapsed = nowMs - thenMs;
  if (elapsed < MS_PER_MINUTE) return 'just now';
  if (elapsed < MS_PER_HOUR) return `${Math.floor(elapsed / MS_PER_MINUTE)} min ago`;
  const then = new Date(thenMs);
  const thenDay = logicalDayOf(then, tz, 0);
  const days = daysBetween(thenDay, logicalDayOf(new Date(nowMs), tz, 0));
  if (days === 0) return `at ${fmtTime(then, tz)}`;
  if (days === 1) return `yesterday at ${fmtTime(then, tz)}`;
  return `on ${fmtDayShort(thenDay)}`;
}

/** 'Today', 'Yesterday', 'Tomorrow', the weekday within the surrounding week, else 'Fri 16 Oct'. */
export function fmtRelativeDay(day: LogicalDay, today: LogicalDay): string {
  const offset = daysBetween(today, day);
  if (offset === 0) return 'Today';
  if (offset === -1) return 'Yesterday';
  if (offset === 1) return 'Tomorrow';
  if (Math.abs(offset) < 7) return fmtWeekday(day);
  return fmtDayShort(day);
}
