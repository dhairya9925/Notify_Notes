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

const timeOnlyFmt = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

const weekdayShortFmt = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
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

export function formatNowLabel(now = new Date()): string {
  return `Now, ${timeOnlyFmt.format(now)}`;
}

export function formatLateness(lateSeconds: number): string {
  if (lateSeconds < 60) return `${lateSeconds}s ago`;
  if (lateSeconds < 3600) return `${Math.floor(lateSeconds / 60)}m ago`;
  if (lateSeconds < 86400) {
    const h = Math.floor(lateSeconds / 3600);
    const m = Math.floor((lateSeconds % 3600) / 60);
    return m === 0 ? `${h}h ago` : `${h}h ${m}m ago`;
  }
  const d = Math.floor(lateSeconds / 86400);
  const h = Math.floor((lateSeconds % 86400) / 3600);
  return h === 0 ? `${d}d ago` : `${d}d ${h}h ago`;
}

export function formatRelativeDue(
  iso: string | null,
  now = new Date()
): { label: string; isOverdue: boolean } {
  if (!iso) return { label: "", isOverdue: false };
  const target = new Date(iso);
  if (Number.isNaN(target.getTime())) return { label: "", isOverdue: false };

  const diffMs = target.getTime() - now.getTime();
  if (diffMs < 0) {
    const mins = Math.max(1, Math.floor(Math.abs(diffMs) / 60_000));
    if (mins < 60) {
      return { label: `${mins}m overdue`, isOverdue: true };
    }
    const hours = Math.floor(mins / 60);
    if (hours < 24) {
      return { label: `${hours}h overdue`, isOverdue: true };
    }
    const days = Math.floor(hours / 24);
    return { label: `${days}d overdue`, isOverdue: true };
  }

  const mins = Math.round(diffMs / 60_000);
  if (mins < 1) return { label: "now", isOverdue: false };
  if (mins < 60) return { label: `in ${mins}m`, isOverdue: false };

  if (isTodayUtc(iso, now)) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h < 12) {
      return {
        label: m === 0 ? `in ${h}h` : `in ${h}h ${m}m`,
        isOverdue: false,
      };
    }
    return { label: `Today ${timeOnlyFmt.format(target)}`, isOverdue: false };
  }

  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (toLocalDayKey(target) === toLocalDayKey(tomorrow)) {
    return { label: `Tomorrow ${timeOnlyFmt.format(target)}`, isOverdue: false };
  }

  const sixDaysOut = new Date(now);
  sixDaysOut.setDate(now.getDate() + 6);
  if (target.getTime() <= sixDaysOut.getTime()) {
    return {
      label: `${weekdayShortFmt.format(target)} ${timeOnlyFmt.format(target)}`,
      isOverdue: false,
    };
  }

  return { label: formatShortDateTime(iso), isOverdue: false };
}

export function formatNextUpLabel(
  iso: string,
  now = new Date()
): { label: string; isOverdue: boolean } {
  const rel = formatRelativeDue(iso, now);
  if (!rel.label) return { label: "Scheduled", isOverdue: false };
  if (rel.isOverdue) {
    return { label: `Missed, ${rel.label}`, isOverdue: true };
  }
  return { label: `Next up, ${rel.label}`, isOverdue: false };
}

export function computePresetReminderDate(
  preset: "1h" | "3h" | "tomorrow_9" | "next_monday",
  now = new Date()
): Date {
  const out = new Date(now);
  switch (preset) {
    case "1h":
      out.setMinutes(out.getMinutes() + 60);
      return out;
    case "3h":
      out.setMinutes(out.getMinutes() + 180);
      return out;
    case "tomorrow_9":
      out.setDate(out.getDate() + 1);
      out.setHours(9, 0, 0, 0);
      return out;
    case "next_monday": {
      const daysUntilMonday = ((1 - out.getDay() + 7) % 7) || 7;
      out.setDate(out.getDate() + daysUntilMonday);
      out.setHours(9, 0, 0, 0);
      return out;
    }
  }
}

export function toLocalDayKey(input: Date | string): string {
  const d = typeof input === "string" ? new Date(input) : input;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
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

const weekdayLongFmt = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
});

export function formatTimeOnly(input: Date | string): string {
  const d = typeof input === "string" ? new Date(input) : input;
  if (Number.isNaN(d.getTime())) return "";
  return timeOnlyFmt.format(d);
}

export function formatHeroReminderHeading(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const timeStr = timeOnlyFmt.format(d);
  const targetKey = toLocalDayKey(d);
  const todayKey = toLocalDayKey(now);
  if (targetKey === todayKey) {
    return `Today, ${timeStr}`;
  }
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (targetKey === toLocalDayKey(tomorrow)) {
    return `Tomorrow, ${timeStr}`;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (targetKey === toLocalDayKey(yesterday)) {
    return `Yesterday, ${timeStr}`;
  }
  return `${shortDateFmt.format(d)}, ${timeStr}`;
}

export function describeRecurrenceRule(
  rrule: string | null | undefined,
  targetDate: Date | null
): string | null {
  if (!rrule) return null;
  if (rrule.includes("FREQ=DAILY")) return "Repeats daily";
  if (rrule.includes("BYDAY=MO,TU,WE,TH,FR")) return "Repeats weekdays";
  if (rrule.includes("FREQ=WEEKLY")) {
    return targetDate
      ? `Repeats every ${weekdayLongFmt.format(targetDate)}`
      : "Repeats weekly";
  }
  if (rrule.includes("FREQ=MONTHLY")) return "Repeats monthly";
  return "Repeats";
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
