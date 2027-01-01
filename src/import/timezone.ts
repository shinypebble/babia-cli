/**
 * Convert a wall-clock time in an IANA zone to ISO-8601 with offset.
 *
 * BabyTime exports have no offset, so the recording zone is a required
 * input. `Intl` knows each zone's offset on a given date (DST included);
 * the offset depends on the instant, and the instant depends on the offset,
 * so try the offsets around that day and keep each one that round-trips.
 */

export interface WallTime {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number; // 0-23
  minute: number;
}

/**
 * One key for every spelling of a zone: `Intl` takes it in any case, and each
 * spelling would stay in memory. Only A to Z, because the Kelvin sign also has a
 * small "k", and `Intl` refuses it.
 */
export const zoneKey = (timeZone: string) =>
  timeZone.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  const zone = zoneKey(timeZone);
  let fmt = formatters.get(zone);
  if (!fmt) {
    // Throws RangeError for an unknown zone: exactly what we want.
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(zone, fmt);
  }
  return fmt;
}

/** A moment as the zone's clock showed it: "2026-09-05T02:15:00+09:00". */
export function momentAt(utcMs: number, timeZone: string): string {
  const offset = offsetMinutesAt(timeZone, utcMs);
  const local = new Date(utcMs + offset * 60_000);
  const wall = {
    year: local.getUTCFullYear(),
    month: local.getUTCMonth() + 1,
    day: local.getUTCDate(),
    hour: local.getUTCHours(),
    minute: local.getUTCMinutes(),
  };
  return isoAt(wall, offset);
}

/** Offset of `timeZone` at instant `utcMs`, in minutes east of UTC. */
function offsetMinutesAt(timeZone: string, utcMs: number): number {
  const parts = Object.fromEntries(
    formatter(timeZone)
      .formatToParts(new Date(utcMs))
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) % 24,
    Number(parts.minute),
    Number(parts.second),
  );
  return Math.round((asUtc - utcMs) / 60_000);
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/**
 * Every moment when a clock in the zone showed this time, earliest first: two
 * in the hour that comes twice when the clocks go back, and none in the hour
 * that they skip when they go forward. "2026-09-05T02:15:00+09:00" is 2:15 in Seoul.
 */
export function momentsOf(wall: WallTime, timeZone: string): string[] {
  const naiveUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  const day = 24 * 3_600_000;
  const offsets = [naiveUtc - day, naiveUtc + day].map((ms) => offsetMinutesAt(timeZone, ms));
  return [...new Set(offsets)]
    .filter((offset) => offsetMinutesAt(timeZone, naiveUtc - offset * 60_000) === offset)
    .sort((a, b) => b - a)
    .map((offset) => isoAt(wall, offset));
}

function isoAt(wall: WallTime, offset: number): string {
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  return (
    `${wall.year}-${pad(wall.month)}-${pad(wall.day)}` +
    `T${pad(wall.hour)}:${pad(wall.minute)}:00` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

export function assertTimeZone(timeZone: string): void {
  formatter(timeZone);
}
