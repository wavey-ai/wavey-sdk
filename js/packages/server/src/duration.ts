// Durations as server developers commonly write them: a number of seconds, or a
// string such as "90s", "10m", "6h", "1d" (also "1h30m").

const UNIT_S: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400 };

/** Seconds from a number or a duration string. Throws RangeError on bad input. */
export function parseDuration(value: number | string): number {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) throw new RangeError(`duration must be positive: ${value}`);
    return Math.floor(value);
  }
  const text = value.trim();
  if (/^\d+$/.test(text)) return parseDuration(Number(text));
  const re = /(\d+)\s*([smhd])/gy;
  let total = 0;
  let consumed = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    total += Number(m[1]) * (UNIT_S[m[2] as string] as number);
    consumed = re.lastIndex;
  }
  if (consumed !== text.length || total <= 0) throw new RangeError(`not a duration: "${value}" (use e.g. 90s, 10m, 6h, 1d)`);
  return total;
}
