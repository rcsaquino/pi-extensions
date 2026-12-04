/**
 * Tool output shows stored instants in the user's timezone. Storage stays UTC
 * ISO 8601; this module only formats strings for display.
 */

export type TimestampMode = "local" | "utc";

/** Set to `utc` for the previous, timezone-free output. */
export const TIMESTAMP_MODE_ENV = "PI_MEMORIA_TIMESTAMPS";

/** Anything other than an explicit `utc` (case-insensitive) means local time. */
export function resolveTimestampMode(value: string | undefined): TimestampMode {
  return value?.trim().toLowerCase() === "utc" ? "utc" : "local";
}

/** The zone the host clock and Intl report, treated as the user's zone. */
export function hostTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export interface FormatTimestampOptions {
  mode?: TimestampMode;
  timeZone?: string;
}

const OFFSET_PATTERN = /^GMT([+-])(\d{2}):(\d{2})$/;
const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      timeZoneName: "longOffset",
    });
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

function fieldsAt(epoch: number, timeZone: string): Map<string, string> {
  return new Map(formatterFor(timeZone).formatToParts(new Date(epoch)).map((part) => [part.type, part.value]));
}

function offsetSuffix(zoneName: string): string | undefined {
  if (zoneName === "GMT") return "+00:00";
  const match = OFFSET_PATTERN.exec(zoneName);
  return match ? `${match[1]}${match[2]}:${match[3]}` : undefined;
}

/**
 * A stored UTC instant rendered as local ISO 8601 with a numeric offset, to the
 * second, for example `2026-12-04T21:04:01+08:00`. `utc` mode and unparseable
 * input return the value unchanged.
 */
export function formatTimestamp(value: string, options: FormatTimestampOptions = {}): string {
  const mode = options.mode ?? resolveTimestampMode(process.env[TIMESTAMP_MODE_ENV]);
  if (mode === "utc") return value;

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;

  const timeZone = options.timeZone ?? hostTimeZone();
  const fields = fieldsAt(date.getTime(), timeZone);
  const offset = offsetSuffix(fields.get("timeZoneName") ?? "");
  const year = fields.get("year");
  const month = fields.get("month");
  const day = fields.get("day");
  const hour = fields.get("hour");
  const minute = fields.get("minute");
  const second = fields.get("second");
  if (!offset || !year || !month || !day || !hour || !minute || !second) return value;

  return `${year}-${month}-${day}T${hour}:${minute}:${second}${offset}`;
}

function offsetMillisecondsAt(epoch: number, timeZone: string): number | undefined {
  const suffix = offsetSuffix(fieldsAt(epoch, timeZone).get("timeZoneName") ?? "");
  if (!suffix) return undefined;
  const sign = suffix.startsWith("-") ? -1 : 1;
  const [hours, minutes] = suffix.slice(1).split(":").map(Number);
  if (hours === undefined || minutes === undefined) return undefined;
  return sign * (hours * 60 + minutes) * 60_000;
}

/**
 * Epoch milliseconds of local midnight for a `YYYY-MM-DD` date in `timeZone`,
 * or `undefined` when the value is not a real calendar date in that zone.
 */
export function localDateStart(value: string, timeZone = hostTimeZone()): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMidnight = Date.UTC(year, month - 1, day);

  let instant = utcMidnight;
  for (let attempt = 0; attempt < 2; attempt++) {
    const offset = offsetMillisecondsAt(instant, timeZone);
    if (offset === undefined) return undefined;
    const next = utcMidnight - offset;
    if (next === instant) break;
    instant = next;
  }

  const fields = fieldsAt(instant, timeZone);
  const sameDay = Number(fields.get("year")) === year
    && Number(fields.get("month")) === month
    && Number(fields.get("day")) === day;
  return sameDay ? instant : undefined;
}
