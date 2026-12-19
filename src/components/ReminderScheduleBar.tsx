import { useEffect, useMemo, useRef, useState } from "react";
import {
  describeRecurrenceRule,
  formatHeroReminderHeading,
  formatRelativeDue,
  formatTime24,
  formatTimeOnly,
  parseCustomTimeInput,
  toLocalDayKey,
} from "../lib/dates";
import {
  detectMatchingPreset,
  getPresetTargetDate,
  REMINDER_PRESETS,
  type ReminderPresetKey,
} from "../lib/reminders";
import type { RecurrenceMode, Reminder } from "../lib/types";

const WEEK_HEADERS = ["M", "T", "W", "T", "F", "S", "S"] as const;

const REPEAT_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "", label: "Once" },
  { value: "FREQ=DAILY;INTERVAL=1", label: "Daily" },
  { value: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", label: "Weekdays" },
  { value: "FREQ=WEEKLY;INTERVAL=1", label: "Weekly" },
  { value: "FREQ=MONTHLY;INTERVAL=1", label: "Monthly" },
];

const QUICK_TIMES: ReadonlyArray<{ label: string; hour24: number; minute: number }> = [
  { label: "9:00 AM", hour24: 9, minute: 0 },
  { label: "12:00 PM", hour24: 12, minute: 0 },
  { label: "3:00 PM", hour24: 15, minute: 0 },
  { label: "6:00 PM", hour24: 18, minute: 0 },
];

interface ReminderScheduleBarProps {
  currentReminderIso: string | null;
  activeReminder?: Reminder;
  scheduledDayKeys?: ReadonlySet<string>;
  now: Date;
  saving?: boolean;
  error?: string | null;
  onApply: (
    target: Date | null,
    rrule: string,
    recurrenceMode: RecurrenceMode
  ) => Promise<void>;
}

function sameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function isBeforeToday(date: Date, now: Date): boolean {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return date.getTime() < startOfToday.getTime();
}

function buildMonthCells(viewMonth: Date): Array<{ date: Date; inMonth: boolean }> {
  const year = viewMonth.getFullYear();
  const month = viewMonth.getMonth();
  const firstOfMonth = new Date(year, month, 1);
  const startOffset = (firstOfMonth.getDay() + 6) % 7;
  const gridStart = new Date(year, month, 1 - startOffset);

  const cells: Array<{ date: Date; inMonth: boolean }> = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    cells.push({ date: d, inMonth: d.getMonth() === month });
  }
  if (cells.slice(35).every((c) => !c.inMonth)) {
    return cells.slice(0, 35);
  }
  return cells;
}

export function ReminderScheduleBar({
  currentReminderIso,
  activeReminder,
  scheduledDayKeys,
  now,
  saving = false,
  error = null,
  onApply,
}: ReminderScheduleBarProps) {
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [timeDraft, setTimeDraft] = useState("");
  const [timeFocused, setTimeFocused] = useState(false);
  const [timeError, setTimeError] = useState<string | null>(null);
  const cancelTimeEditRef = useRef(false);

  const scheduledDate = useMemo(() => {
    if (!currentReminderIso) return null;
    const d = new Date(currentReminderIso);
    return Number.isNaN(d.getTime()) ? null : d;
  }, [currentReminderIso]);

  const [viewMonth, setViewMonth] = useState(() => {
    const base = scheduledDate ?? now;
    return new Date(base.getFullYear(), base.getMonth(), 1);
  });

  useEffect(() => {
    if (scheduledDate) {
      setViewMonth(new Date(scheduledDate.getFullYear(), scheduledDate.getMonth(), 1));
    }
    if (!timeFocused) {
      setTimeDraft(scheduledDate ? formatTimeOnly(scheduledDate) : "");
      setTimeError(null);
    }
    // Only resync when the underlying scheduled time changes, not on blur
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheduledDate]);

  const rrule = activeReminder?.rrule ?? "";
  const recMode: RecurrenceMode = activeReminder?.recurrence_mode ?? "fixed_schedule";
  const reminderRel = formatRelativeDue(currentReminderIso, now);
  const matchedPreset = useMemo(
    () => detectMatchingPreset(currentReminderIso, now),
    [currentReminderIso, now]
  );

  const repeatDesc = useMemo(
    () => describeRecurrenceRule(rrule, scheduledDate),
    [rrule, scheduledDate]
  );

  const heroSubtext = useMemo(() => {
    if (!currentReminderIso) {
      return "Pick a quick option or choose a date.";
    }
    const parts = [reminderRel.label, repeatDesc].filter(Boolean);
    return parts.join(" · ");
  }, [currentReminderIso, reminderRel.label, repeatDesc]);

  const monthCells = useMemo(() => buildMonthCells(viewMonth), [viewMonth]);
  const monthLabel = viewMonth.toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
  });

  const handlePresetClick = async (key: ReminderPresetKey) => {
    const dt = getPresetTargetDate(key);
    await onApply(dt, rrule, recMode);
  };

  const handleSelectDay = async (day: Date) => {
    const base = scheduledDate ?? new Date(now);
    let hours = scheduledDate ? base.getHours() : 9;
    let minutes = scheduledDate ? base.getMinutes() : 0;

    // If picking today with no prior scheduled time and 9:00 AM already passed, default +1h
    if (!scheduledDate && sameLocalDay(day, now)) {
      const candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes);
      if (candidate.getTime() <= now.getTime()) {
        const nextHour = new Date(now.getTime() + 60 * 60_000);
        hours = nextHour.getHours();
        minutes = nextHour.getMinutes();
      }
    }

    const next = new Date(
      day.getFullYear(),
      day.getMonth(),
      day.getDate(),
      hours,
      minutes,
      0,
      0
    );
    await onApply(next, rrule, recMode);
  };

  const handleStepTime = async (deltaMinutes: number) => {
    const base = scheduledDate
      ? new Date(scheduledDate)
      : (() => {
          const fallback = new Date(now);
          fallback.setHours(9, 0, 0, 0);
          if (fallback.getTime() <= now.getTime()) {
            fallback.setDate(fallback.getDate() + 1);
          }
          return fallback;
        })();
    if (scheduledDate) {
      base.setMinutes(base.getMinutes() + deltaMinutes);
    }
    await onApply(base, rrule, recMode);
  };

  const handlePickQuickTime = async (hour24: number, minute: number) => {
    const base = scheduledDate ? new Date(scheduledDate) : new Date(now);
    const next = new Date(
      base.getFullYear(),
      base.getMonth(),
      base.getDate(),
      hour24,
      minute,
      0,
      0
    );
    if (!scheduledDate && next.getTime() <= now.getTime()) {
      next.setDate(next.getDate() + 1);
    }
    await onApply(next, rrule, recMode);
  };

  const handleCommitCustomTime = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setTimeError(null);
      setTimeDraft(scheduledDate ? formatTimeOnly(scheduledDate) : "");
      return;
    }
    const parsed = parseCustomTimeInput(trimmed);
    if (!parsed) {
      setTimeError("Enter a time like 14:53 or 2:53 PM");
      return;
    }
    setTimeError(null);
    if (
      scheduledDate &&
      scheduledDate.getHours() === parsed.hour24 &&
      scheduledDate.getMinutes() === parsed.minute
    ) {
      setTimeDraft(formatTimeOnly(scheduledDate));
      return;
    }
    await handlePickQuickTime(parsed.hour24, parsed.minute);
  };

  const handleChangeRepeat = async (nextRule: string, nextMode = recMode) => {
    const target = scheduledDate ?? getPresetTargetDate("tomorrow_9");
    await onApply(target, nextRule, nextMode);
  };

  return (
    <section className="reminder-section" aria-label="Reminder">
      <div className="reminder-section-top">
        <span className="reminder-section-label">Reminder</span>
        {currentReminderIso && (
          <button
            type="button"
            className="reminder-clear-link"
            disabled={saving}
            onClick={() => void onApply(null, "", "fixed_schedule")}
          >
            Clear
          </button>
        )}
      </div>

      <div
        className={`reminder-hero-heading ${
          !currentReminderIso
            ? "is-empty"
            : reminderRel.isOverdue
              ? "is-overdue"
              : ""
        }`}
      >
        {currentReminderIso
          ? formatHeroReminderHeading(currentReminderIso, now)
          : "Not scheduled"}
      </div>
      <div
        className={`reminder-hero-sub ${
          currentReminderIso && reminderRel.isOverdue ? "is-overdue" : ""
        }`}
      >
        {heroSubtext}
      </div>

      <div className="reminder-presets-row">
        {REMINDER_PRESETS.map((preset) => (
          <button
            key={preset.key}
            type="button"
            aria-pressed={matchedPreset === preset.key}
            className={`reminder-pill-btn ${
              matchedPreset === preset.key ? "is-active" : ""
            }`}
            disabled={saving}
            onClick={() => void handlePresetClick(preset.key)}
          >
            {preset.label}
          </button>
        ))}

        <button
          type="button"
          aria-expanded={calendarOpen}
          className={`reminder-pill-btn ${calendarOpen ? "is-open" : ""}`}
          disabled={saving}
          onClick={() => setCalendarOpen((v) => !v)}
        >
          Pick a date
        </button>
      </div>

      {calendarOpen && (
        <div className="cal-inline-drawer" aria-label="Date and time picker">
          <div className="cal-inline-card">
            <div className="cal-header">
              <button
                type="button"
                className="cal-nav-btn cal-nav-prev"
                aria-label="Previous month"
                onClick={() =>
                  setViewMonth(
                    (m) => new Date(m.getFullYear(), m.getMonth() - 1, 1)
                  )
                }
              />
              <span className="cal-month-label">{monthLabel}</span>
              <button
                type="button"
                className="cal-nav-btn cal-nav-next"
                aria-label="Next month"
                onClick={() =>
                  setViewMonth(
                    (m) => new Date(m.getFullYear(), m.getMonth() + 1, 1)
                  )
                }
              />
            </div>

            <div className="cal-weekdays" aria-hidden="true">
              {WEEK_HEADERS.map((d, i) => (
                <span key={`${d}-${i}`} className="cal-weekday">
                  {d}
                </span>
              ))}
            </div>

            <div className="cal-grid" role="grid" aria-label={monthLabel}>
              {monthCells.map((cell) => {
                if (!cell.inMonth) {
                  return <span key={cell.date.toISOString()} className="cal-day-spacer" />;
                }
                const dayKey = toLocalDayKey(cell.date);
                const isSelected = scheduledDate ? sameLocalDay(cell.date, scheduledDate) : false;
                const isToday = sameLocalDay(cell.date, now);
                const isPast = isBeforeToday(cell.date, now);
                const hasDue = scheduledDayKeys?.has(dayKey) || isSelected;
                return (
                  <button
                    key={dayKey}
                    type="button"
                    aria-pressed={isSelected}
                    disabled={saving}
                    className={[
                      "cal-day-btn",
                      isPast ? "is-past" : "",
                      isToday ? "is-today" : "",
                      isSelected ? "is-selected" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    onClick={() => void handleSelectDay(cell.date)}
                  >
                    <span>{cell.date.getDate()}</span>
                    <span
                      className={`cal-day-dot ${hasDue ? "has-due" : ""}`}
                      aria-hidden="true"
                    />
                  </button>
                );
              })}
            </div>
          </div>

          <div className="cal-time-stepper-row">
            <span className="cal-section-label">Time</span>
            <div className="cal-stepper-controls">
              <button
                type="button"
                className="cal-step-btn"
                aria-label="Earlier by 15 minutes"
                disabled={saving}
                onClick={() => void handleStepTime(-15)}
              >
                −
              </button>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const input = e.currentTarget.querySelector("input");
                  input?.blur();
                }}
              >
                <input
                  type="text"
                  className={`cal-time-input ${timeError ? "is-invalid" : ""}`}
                  inputMode="text"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={saving}
                  placeholder="14:53"
                  aria-label="Custom time (for example 14:53 or 2:53 PM)"
                  title="Type a time like 14:53 or 2:53 PM and press Enter"
                  value={timeDraft}
                  onFocus={(e) => {
                    cancelTimeEditRef.current = false;
                    setTimeFocused(true);
                    setTimeError(null);
                    const nextVal = scheduledDate ? formatTime24(scheduledDate) : "";
                    setTimeDraft(nextVal);
                    const input = e.currentTarget;
                    window.requestAnimationFrame(() => input.select());
                  }}
                  onChange={(e) => {
                    setTimeDraft(e.target.value);
                    if (timeError) setTimeError(null);
                  }}
                  onBlur={() => {
                    setTimeFocused(false);
                    if (cancelTimeEditRef.current) {
                      cancelTimeEditRef.current = false;
                      setTimeError(null);
                      setTimeDraft(scheduledDate ? formatTimeOnly(scheduledDate) : "");
                      return;
                    }
                    void handleCommitCustomTime(timeDraft);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      cancelTimeEditRef.current = true;
                      e.currentTarget.blur();
                    }
                  }}
                />
              </form>
              <button
                type="button"
                className="cal-step-btn"
                aria-label="Later by 15 minutes"
                disabled={saving}
                onClick={() => void handleStepTime(15)}
              >
                +
              </button>
            </div>
          </div>

          {timeError && (
            <div className="cal-time-error" role="alert">
              {timeError}
            </div>
          )}

          <div className="cal-quick-times">
            {QUICK_TIMES.map((qt) => {
              const active =
                scheduledDate !== null &&
                scheduledDate.getHours() === qt.hour24 &&
                scheduledDate.getMinutes() === qt.minute;
              return (
                <button
                  key={qt.label}
                  type="button"
                  disabled={saving}
                  className={`reminder-pill-btn ${active ? "is-active" : ""}`}
                  onClick={() => void handlePickQuickTime(qt.hour24, qt.minute)}
                >
                  {qt.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {currentReminderIso && (
        <div className="repeat-section">
          <span className="reminder-section-label">Repeat</span>
          <div className="repeat-segmented-track" role="group" aria-label="Repeat frequency">
            {REPEAT_OPTIONS.map((opt) => (
              <button
                key={opt.label}
                type="button"
                disabled={saving}
                aria-pressed={rrule === opt.value}
                className={`repeat-seg-btn ${rrule === opt.value ? "is-active" : ""}`}
                onClick={() => void handleChangeRepeat(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {rrule && (
            <div className="cal-quick-times" style={{ marginTop: "6px" }}>
              {(
                [
                  ["fixed_schedule", "Fixed schedule"],
                  ["after_completion", "After completion"],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  disabled={saving}
                  className={`reminder-pill-btn ${recMode === mode ? "is-active" : ""}`}
                  onClick={() => void handleChangeRepeat(rrule, mode)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {error && <div style={{ fontSize: "12px", color: "var(--overdue)" }}>{error}</div>}
    </section>
  );
}
