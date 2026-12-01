function parseStartMinutes(startTime: string | null | undefined): number {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec((startTime || '00:00').trim());
  if (!match) return 0;
  return Number(match[1]) * 60 + Number(match[2]);
}

function addDaysToYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function getLocalParts(instant: Date, timezone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone || 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const map: Record<string, number> = {};
  for (const part of fmt.formatToParts(instant)) {
    if (part.type !== 'literal') {
      map[part.type] = Number(part.value);
    }
  }
  const hour = map.hour === 24 ? 0 : map.hour;
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour,
    minute: map.minute,
    second: map.second,
  };
}

function localWallTimeToUtc(
  ymd: string,
  hour: number,
  minute: number,
  timezone: string,
): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  const targetWallMs = Date.UTC(y, m - 1, d, hour, minute, 0, 0);
  let guessMs = targetWallMs;
  for (let i = 0; i < 3; i++) {
    const parts = getLocalParts(new Date(guessMs), timezone);
    const seenWallMs = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
      0,
    );
    const diff = targetWallMs - seenWallMs;
    if (diff === 0) break;
    guessMs += diff;
  }
  return new Date(guessMs);
}

export function currentBusinessDate(
  timezone: string,
  startTime = '00:00',
  nowInstant: Date = new Date(),
): string {
  const startMin = parseStartMinutes(startTime);
  const parts = getLocalParts(nowInstant, timezone);
  const ymd = `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
  const currentMin = parts.hour * 60 + parts.minute;
  return currentMin < startMin ? addDaysToYmd(ymd, -1) : ymd;
}

export function businessDateForInstant(
  isoString: string,
  timezone: string,
  startTime = '00:00',
): string {
  return currentBusinessDate(timezone, startTime, new Date(isoString));
}

export function dayBoundsUtc(
  businessDate: string,
  timezone: string,
  startTime = '00:00',
): [string, string] {
  const startMin = parseStartMinutes(startTime);
  const hour = Math.floor(startMin / 60);
  const minute = startMin % 60;
  const startUtc = localWallTimeToUtc(businessDate, hour, minute, timezone);
  const nextDate = addDaysToYmd(businessDate, 1);
  const endUtc = localWallTimeToUtc(nextDate, hour, minute, timezone);
  return [startUtc.toISOString(), endUtc.toISOString()];
}

export function rangeBoundsUtc(
  fromDate: string,
  toDate: string,
  timezone: string,
  startTime = '00:00',
): [string, string] {
  const [startIso] = dayBoundsUtc(fromDate, timezone, startTime);
  const [, endIso] = dayBoundsUtc(toDate, timezone, startTime);
  return [startIso, endIso];
}

export function shiftBusinessDate(ymd: string, deltaDays: number): string {
  return addDaysToYmd(ymd, deltaDays);
}

export function localHourOf(isoString: string, timezone: string): number {
  return getLocalParts(new Date(isoString), timezone).hour;
}
