/** Minutes since midnight for an "HH:MM" string. */
export function timeToMin(hhmm: string): number {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

/** A compact duration for Telegram messages: "30m", "1h", "1.5h". */
export function formatDurationMin(min: number): string {
  if (min < 60) return `${min}m`;
  if (min % 60 === 0) return `${min / 60}h`;
  return `${Math.floor(min / 60)}.5h`;
}
