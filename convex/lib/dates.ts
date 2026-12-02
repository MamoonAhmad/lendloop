import { ConvexError } from "convex/values";
import { LIMITS } from "./constants";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Today's date in UTC as YYYY-MM-DD. */
export function todayUtc(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

function parse(date: string): number {
  if (!ISO_DATE.test(date)) throw new ConvexError(`Invalid date: ${date}`);
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== date) {
    throw new ConvexError(`Invalid date: ${date}`);
  }
  return ms;
}

export function validateLoanRange(startDate: string, endDate: string, now = Date.now()) {
  const start = parse(startDate);
  const end = parse(endDate);
  if (startDate < todayUtc(now)) throw new ConvexError("Start date can't be in the past.");
  if (end < start) throw new ConvexError("End date must be on or after the start date.");
  if ((end - start) / DAY_MS + 1 > LIMITS.maxLoanDays) {
    throw new ConvexError(`Loans can be at most ${LIMITS.maxLoanDays} days.`);
  }
}

/** Inclusive ranges overlap. ISO dates compare correctly as strings. */
export function rangesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string) {
  return aStart <= bEnd && bStart <= aEnd;
}
