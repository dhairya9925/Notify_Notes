import { api } from "./api";
import { computePresetReminderDate, type ReminderPresetKey } from "./dates";
import type { Item, RecurrenceMode, Reminder } from "./types";

export type { ReminderPresetKey };

export const REMINDER_PRESETS: ReadonlyArray<{
  key: ReminderPresetKey;
  label: string;
}> = [
  { key: "10m", label: "In 10 min" },
  { key: "30m", label: "In 30 min" },
  { key: "1h", label: "In 1 hour" },
  { key: "3h", label: "In 3 hours" },
  { key: "tomorrow_9", label: "Tomorrow 9:00" },
  { key: "next_monday", label: "Next Monday" },
];

export function detectMatchingPreset(
  iso: string | null,
  now = new Date()
): ReminderPresetKey | null {
  if (!iso) return null;
  const target = new Date(iso);
  if (Number.isNaN(target.getTime())) return null;

  for (const preset of REMINDER_PRESETS) {
    const expected = computePresetReminderDate(preset.key, now);
    if (Math.abs(target.getTime() - expected.getTime()) <= 90_000) {
      return preset.key;
    }
  }
  return null;
}

export interface SaveReminderOptions {
  itemId: string;
  existingReminders: Reminder[];
  target: Date | null;
  timezone: string;
  rrule?: string;
  recurrenceMode?: RecurrenceMode;
  isCritical?: boolean;
}

export async function saveItemReminder({
  itemId,
  existingReminders,
  target,
  timezone,
  rrule = "",
  recurrenceMode = "fixed_schedule",
  isCritical = false,
}: SaveReminderOptions): Promise<{ updatedItem: Item; reminders: Reminder[] }> {
  const pending = existingReminders.filter(
    (r) => r.state !== "acknowledged" && r.state !== "skipped"
  );
  for (const rem of pending) {
    await api.deleteReminder(rem.id);
  }

  let updatedItem: Item;
  if (target) {
    const iso = target.toISOString();
    updatedItem = await api.updateItem(itemId, { due_at_utc: iso });
    await api.addReminder({
      item_id: itemId,
      trigger_at_utc: iso,
      timezone,
      rrule: rrule || null,
      recurrence_mode: recurrenceMode,
      is_critical: isCritical,
    });
  } else {
    updatedItem = await api.updateItem(itemId, { due_at_utc: null });
  }

  const reminders = await api.listItemReminders(itemId);
  return { updatedItem, reminders };
}

export function getPresetTargetDate(key: ReminderPresetKey, now = new Date()): Date {
  return computePresetReminderDate(key, now);
}

