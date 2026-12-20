export const plural = (count: number, word: string) =>
  `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;

export function duration(ms: number | null): string {
  if (ms === null) return 'Video';
  return clock(Math.max(1, Math.round(ms / 1000)));
}

/** A position in a video, like `1:05` or `1:02:03`. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds || 0));
  const parts = [
    Math.floor(whole / 3600),
    Math.floor(whole / 60) % 60,
    whole % 60,
  ];
  if (!parts[0]) parts.shift();
  return parts
    .map((part, i) => (i ? String(part).padStart(2, '0') : part))
    .join(':');
}

/** The clock where it was taken if the file has that, and otherwise the moment, on this one's. */
export function takenAt(item: {
  taken_at: number;
  taken_local: number | null;
}): string {
  return new Date((item.taken_local ?? item.taken_at) * 1000).toLocaleString(
    undefined,
    {
      dateStyle: 'long',
      timeStyle: 'short',
      ...(item.taken_local !== null && { timeZone: 'UTC' }),
    },
  );
}

/** Splits a list into rows. */
export function chunk<T>(list: T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < list.length; i += size)
    rows.push(list.slice(i, i + size));
  return rows;
}
