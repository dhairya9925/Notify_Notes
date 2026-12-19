import { describe, expect, it } from "vitest";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { applySurroundSelection, VSCODE_KEYBINDINGS } from "../editor/vscodeKeymap";
import { renderSafeMarkdown } from "../lib/markdown";
import {
  computePresetReminderDate,
  describeRecurrenceRule,
  formatHeroReminderHeading,
  formatNowLabel,
  formatRelativeDue,
  parseCustomTimeInput,
} from "../lib/dates";
import { detectMatchingPreset } from "../lib/reminders";
import {
  buildAllTimelineSections,
  buildWeekStrip,
  getNextUpItem,
  getRowTitleAndPreview,
} from "../lib/timeline";
import { computeGlassCssVars } from "../lib/glassTheme";
import type { Item } from "../lib/types";

describe("Markdown sanitization", () => {
  it("strips script tags, event handlers, and javascript URLs", () => {
    const dirty =
      '# Hello\n\n<script>alert(1)</script><img src=x onerror=alert(2)><a href="javascript:alert(3)">bad</a>\n\n- [x] Safe task';
    const html = renderSafeMarkdown(dirty);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("<h1>Hello</h1>");
    expect(html).toContain("Safe task");
  });
});

describe("CodeMirror 6 VS Code keymap & surround-selection", () => {
  it("includes required VS Code editor shortcuts", () => {
    const keys = VSCODE_KEYBINDINGS.map((k) => k.key);
    expect(keys).toContain("Shift-Alt-ArrowDown");
    expect(keys).toContain("Alt-ArrowUp");
    expect(keys).toContain("Mod-Shift-k");
    expect(keys).toContain("Mod-d");
    expect(keys).toContain("Mod-Shift-l");
    expect(keys).toContain("Ctrl-Alt-ArrowDown");
    expect(keys).toContain("Mod-l");
  });

  it("wraps selected text cleanly with matching delimiters", () => {
    const parent = document.createElement("div");
    const view = new EditorView({
      state: EditorState.create({
        doc: "hello world",
        selection: EditorSelection.range(0, 5),
      }),
      parent,
    });

    const handled = applySurroundSelection(view, "(", ")");
    expect(handled).toBe(true);
    expect(view.state.doc.toString()).toBe("(hello) world");
    expect(view.state.selection.main.from).toBe(1);
    expect(view.state.selection.main.to).toBe(6);
    view.destroy();
  });
});

function makeTestItem(overrides: Partial<Item>): Item {
  return {
    id: crypto.randomUUID(),
    title: "Test",
    content_md: "",
    status: "note",
    is_pinned: false,
    tags: [],
    due_at_utc: null,
    checklist: { done: 0, total: 0 },
    created_at_utc: "2026-12-19T08:00:00Z",
    updated_at_utc: "2026-12-19T08:00:00Z",
    completed_at_utc: null,
    deleted_at_utc: null,
    ...overrides,
  };
}

describe("Timeline dates, week strip, and Now grouping", () => {
  it("formats relative due times and overdue states cleanly", () => {
    const now = new Date(2026, 11, 19, 13, 0, 0);
    const in2h12m = new Date(2026, 11, 19, 15, 12, 0).toISOString();
    const past3h = new Date(2026, 11, 19, 10, 0, 0).toISOString();
    const tomorrow9 = new Date(2026, 11, 20, 9, 0, 0).toISOString();

    expect(formatRelativeDue(in2h12m, now)).toEqual({
      label: "in 2h 12m",
      isOverdue: false,
    });
    expect(formatRelativeDue(past3h, now)).toEqual({
      label: "3h overdue",
      isOverdue: true,
    });
    expect(formatRelativeDue(tomorrow9, now).isOverdue).toBe(false);
    expect(formatRelativeDue(tomorrow9, now).label).toContain("Tomorrow");
    expect(formatNowLabel(now)).toMatch(/^Now,/);

    const presetTomorrow = computePresetReminderDate("tomorrow_9", now);
    expect(presetTomorrow.getDate()).toBe(20);
    expect(presetTomorrow.getHours()).toBe(9);
  });

  it("groups Missed above Now line, Today/Upcoming below, and populates week strip dots", () => {
    const now = new Date(2026, 11, 19, 13, 0, 0);
    const overdueItem = makeTestItem({
      title: "Pay bill",
      due_at_utc: new Date(2026, 11, 19, 10, 0, 0).toISOString(),
    });
    const todayItem = makeTestItem({
      title: "Call mom",
      due_at_utc: new Date(2026, 11, 19, 15, 0, 0).toISOString(),
    });
    const futureItem = makeTestItem({
      title: "Flight",
      due_at_utc: new Date(2026, 11, 22, 9, 0, 0).toISOString(),
    });
    const undatedItem = makeTestItem({ title: "", content_md: "Scratch note" });

    const sections = buildAllTimelineSections(
      [futureItem, undatedItem, todayItem, overdueItem],
      now
    );
    expect(sections.missed.map((i) => i.title)).toEqual(["Pay bill"]);
    expect(sections.today.map((i) => i.title)).toEqual(["Call mom"]);
    expect(sections.upcoming.map((i) => i.title)).toEqual(["Flight"]);
    expect(sections.someday).toHaveLength(1);
    expect(getNextUpItem([futureItem, overdueItem, todayItem], now)?.title).toBe(
      "Call mom"
    );

    const strip = buildWeekStrip([todayItem, overdueItem], now);
    expect(strip).toHaveLength(7);
    expect(strip.find((d) => d.isToday)?.hasDue).toBe(true);

    expect(getRowTitleAndPreview("", "Hello world")).toEqual({
      title: "Untitled",
      isUntitled: true,
      preview: "Hello world",
    });
  });

  it("scales ambient glass variables by preset, custom tint, and intensity", () => {
    const dark = computeGlassCssVars({
      glass_preset: "graphite",
      glass_tint: "#252932",
      glass_intensity: 0,
    });
    expect(dark["--orb-opacity-1"]).toBe("0.000");
    expect(dark["--backdrop"]).toBe("#08090c");

    const custom = computeGlassCssVars({
      glass_preset: "custom",
      glass_tint: "#1055cc",
      glass_intensity: 50,
    });
    expect(custom["--orb-opacity-1"]).toBe("0.375");
    expect(custom["--accent"]).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("formats hero reminder heading, weekday recurrence description, and preset matches", () => {
    const now = new Date(2026, 11, 19, 3, 38, 0);
    const in10m = computePresetReminderDate("10m", now);
    const in30m = computePresetReminderDate("30m", now);
    const in3h = computePresetReminderDate("3h", now);
    expect(in10m.getTime() - now.getTime()).toBe(10 * 60_000);
    expect(in30m.getTime() - now.getTime()).toBe(30 * 60_000);
    expect(detectMatchingPreset(in10m.toISOString(), now)).toBe("10m");
    expect(detectMatchingPreset(in30m.toISOString(), now)).toBe("30m");
    expect(formatHeroReminderHeading(in3h.toISOString(), now)).toMatch(/^Today,/);
    expect(describeRecurrenceRule("FREQ=WEEKLY;INTERVAL=1", in3h)).toBe(
      "Repeats every Saturday"
    );
    expect(detectMatchingPreset(in3h.toISOString(), now)).toBe("3h");
  });

  it("parses custom 24-hour and 12-hour times and rejects invalid values", () => {
    expect(parseCustomTimeInput("14:53")).toEqual({ hour24: 14, minute: 53 });
    expect(parseCustomTimeInput("09:05")).toEqual({ hour24: 9, minute: 5 });
    expect(parseCustomTimeInput("1453")).toEqual({ hour24: 14, minute: 53 });
    expect(parseCustomTimeInput("2:53 pm")).toEqual({ hour24: 14, minute: 53 });
    expect(parseCustomTimeInput("12:00 am")).toEqual({ hour24: 0, minute: 0 });
    expect(parseCustomTimeInput("12:00pm")).toEqual({ hour24: 12, minute: 0 });
    expect(parseCustomTimeInput("9am")).toEqual({ hour24: 9, minute: 0 });

    expect(parseCustomTimeInput("")).toBeNull();
    expect(parseCustomTimeInput("25:00")).toBeNull();
    expect(parseCustomTimeInput("14:60")).toBeNull();
    expect(parseCustomTimeInput("13:00 pm")).toBeNull();
    expect(parseCustomTimeInput("0:15 am")).toBeNull();
    expect(parseCustomTimeInput("not a time")).toBeNull();
  });
});

