const shortDateTimeFmt = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

const shortDateFmt = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
});

export function formatShortDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return shortDateTimeFmt.format(date);
}

export function formatShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return shortDateFmt.format(date);
}

export function formatLateness(lateSeconds: number): string {
  if (lateSeconds < 60) return `${lateSeconds}s ago`;
  if (lateSeconds < 3600) return `${Math.floor(lateSeconds / 60)} min ago`;
  if (lateSeconds < 86400) {
    const h = Math.floor(lateSeconds / 3600);
    const m = Math.floor((lateSeconds % 3600) / 60);
    return m === 0 ? `${h} h ago` : `${h} h ${m} min ago`;
  }
  const d = Math.floor(lateSeconds / 86400);
  const h = Math.floor((lateSeconds % 86400) / 3600);
  return h === 0 ? `${d} d ago` : `${d} d ${h} h ago`;
}

export function isTodayUtc(iso: string, now = new Date()): boolean {
  const d = new Date(iso);
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

export function isPastDue(iso: string, now = new Date()): boolean {
  return new Date(iso).getTime() < now.getTime();
}

export function toLocalDatetimeInputValue(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

