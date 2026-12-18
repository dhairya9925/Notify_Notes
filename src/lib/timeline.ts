import { isTodayUtc, toLocalDayKey } from "./dates";
import type { Item } from "./types";

export interface WeekDayCell {
  dayKey: string;
  dayLetter: string;
  dateNum: number;
  isToday: boolean;
  hasDue: boolean;
}

export interface TimelineSections {
  missed: Item[];
  today: Item[];
  upcoming: Item[];
  someday: Item[];
}

const WEEK_LETTERS = ["M", "T", "W", "T", "F", "S", "S"];
const INLINE_BLOB_RE = /!\[([^\]]*)\]\(notify-blob:\/\/[^)]+\)/g;

export function getRowTitleAndPreview(
  rawTitle: string,
  contentMd: string
): { title: string; isUntitled: boolean; preview: string } {
  const clean = rawTitle.trim();
  const isDefault =
    !clean ||
    clean.toLowerCase() === "untitled" ||
    clean.toLowerCase() === "untitled note";

  let preview = "";
  for (const rawLine of contentMd.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("```")) continue;
    const stripped = trimmed
      .replace(INLINE_BLOB_RE, "Image")
      .replace(/^[-*+]\s+\[[ xX]\]\s*/, "")
      .replace(/^#{1,6}\s+/, "")
      .replace(/[*_`~]/g, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .trim();
    if (stripped) {
      preview = stripped;
      break;
    }
  }

  if (!isDefault) {
    return { title: clean, isUntitled: false, preview };
  }
  return { title: "Untitled", isUntitled: true, preview };
}

/**
 * Builds Monday–Sunday strip for the current week, marking today and days with due items.
 */
export function buildWeekStrip(items: Item[], now = new Date()): WeekDayCell[] {
  const dueDays = new Set<string>();
  for (const item of items) {
    if (item.status !== "done" && !item.deleted_at_utc && item.due_at_utc) {
      dueDays.add(toLocalDayKey(item.due_at_utc));
    }
  }

  const todayKey = toLocalDayKey(now);
  const monday = new Date(now);
  const dayOffsetFromMonday = (now.getDay() + 6) % 7;
  monday.setDate(now.getDate() - dayOffsetFromMonday);
  monday.setHours(0, 0, 0, 0);

  return WEEK_LETTERS.map((letter, idx) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + idx);
    const dayKey = toLocalDayKey(d);
    return {
      dayKey,
      dayLetter: letter,
      dateNum: d.getDate(),
      isToday: dayKey === todayKey,
      hasDue: dueDays.has(dayKey),
    };
  });
}

/**
 * Groups active items along the timeline:
 * Missed (above Now line) -> Today -> Upcoming -> Someday.
 */
export function buildAllTimelineSections(
  items: Item[],
  now = new Date()
): TimelineSections {
  const missed: Item[] = [];
  const today: Item[] = [];
  const upcoming: Item[] = [];
  const someday: Item[] = [];
  const nowMs = now.getTime();

  for (const item of items) {
    if (item.status === "done" || item.deleted_at_utc) continue;
    if (!item.due_at_utc) {
      someday.push(item);
      continue;
    }
    const dueMs = new Date(item.due_at_utc).getTime();
    if (dueMs < nowMs) {
      missed.push(item);
    } else if (isTodayUtc(item.due_at_utc, now)) {
      today.push(item);
    } else {
      upcoming.push(item);
    }
  }

  const byDueAsc = (a: Item, b: Item) =>
    new Date(a.due_at_utc ?? 0).getTime() - new Date(b.due_at_utc ?? 0).getTime();

  missed.sort(byDueAsc);
  today.sort(byDueAsc);
  upcoming.sort(byDueAsc);

  return { missed, today, upcoming, someday };
}

/**
 * Picks the next upcoming scheduled note (or earliest overdue if none upcoming).
 */
export function getNextUpItem(items: Item[], now = new Date()): Item | null {
  const sections = buildAllTimelineSections(items, now);
  if (sections.today.length > 0) return sections.today[0];
  if (sections.upcoming.length > 0) return sections.upcoming[0];
  if (sections.missed.length > 0) return sections.missed[0];
  return null;
}

/**
 * Orders active items for the compact glance list cleanly along the timeline.
 */
export function getCompactTimelineList(
  items: Item[],
  now = new Date()
): Item[] {
  const sections = buildAllTimelineSections(items, now);
  return [
    ...sections.missed,
    ...sections.today,
    ...sections.upcoming,
    ...sections.someday,
  ];
}

