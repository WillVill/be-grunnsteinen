import { BookingStatus } from '../bookings/schemas/booking.schema';
import { osloDayBounds, osloYmd, parseOsloYmd } from '../stats/util/oslo-date';

/**
 * Bookings in these statuses hold their dates: a new request cannot overlap them.
 * A pending request holds its dates until the house host approves or rejects it,
 * so two residents never ask for the same days.
 */
export const DATE_HOLDING_STATUSES = [BookingStatus.CONFIRMED, BookingStatus.PENDING];

/** Longest range the calendar endpoint returns, in days. */
export const MAX_CALENDAR_DAYS = 400;

const YMD = /^\d{4}-\d{2}-\d{2}$/;

export function isYmd(value: unknown): value is string {
  if (typeof value !== 'string' || !YMD.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

/** The Oslo calendar days (YYYY-MM-DD, inclusive) that the interval [start, end) touches. */
export function osloDaysTouched(start: Date, end: Date): { firstDay: string; lastDay: string } {
  // A booking that ends exactly at midnight does not touch the next day.
  const lastInstant = end.getTime() > start.getTime() ? new Date(end.getTime() - 1) : start;
  return { firstDay: osloYmd(start), lastDay: osloYmd(lastInstant) };
}

/** Mongo filter for blocks (startDay..endDay, inclusive) that share a day with [start, end). */
export function blocksOverlappingFilter(start: Date, end: Date) {
  const { firstDay, lastDay } = osloDaysTouched(start, end);
  return { startDay: { $lte: lastDay }, endDay: { $gte: firstDay } };
}

/** The instants [start, end) covering the Oslo days firstDay..lastDay inclusive. */
export function osloDayRange(firstDay: string, lastDay: string): { start: Date; end: Date } {
  return { start: parseOsloYmd(firstDay), end: osloDayBounds(parseOsloYmd(lastDay)).end };
}

/** Number of days in firstDay..lastDay inclusive (DST-safe). */
export function dayCount(firstDay: string, lastDay: string): number {
  const ms = Date.parse(`${lastDay}T00:00:00Z`) - Date.parse(`${firstDay}T00:00:00Z`);
  return Math.round(ms / 86_400_000) + 1;
}
