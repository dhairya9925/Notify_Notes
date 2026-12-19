import type { AppSettings } from "./types";

export interface GlassPreset {
  id: string;
  label: string;
  backdrop: string;
  orb1: string;
  orb2: string;
  orb3: string;
  accent: string;
  swatch: string;
}

export const GLASS_PRESETS: GlassPreset[] = [
  {
    id: "graphite",
    label: "Graphite",
    backdrop: "#08090c",
    orb1: "#252932",
    orb2: "#1b1f27",
    orb3: "#2b303c",
    accent: "#b8c4e0",
    swatch: "#252932",
  },
  {
    id: "midnight",
    label: "Midnight",
    backdrop: "#07090e",
    orb1: "#2a3d85",
    orb2: "#1c5a63",
    orb3: "#4b2c70",
    accent: "#a9bcff",
    swatch: "#2a3d85",
  },
  {
    id: "ocean",
    label: "Ocean",
    backdrop: "#060a0f",
    orb1: "#18466e",
    orb2: "#134e5e",
    orb3: "#213659",
    accent: "#8ccfff",
    swatch: "#18466e",
  },
  {
    id: "forest",
    label: "Forest",
    backdrop: "#070b09",
    orb1: "#1b4a3a",
    orb2: "#284b36",
    orb3: "#1d3b42",
    accent: "#8fd4b6",
    swatch: "#1b4a3a",
  },
  {
    id: "amber",
    label: "Amber",
    backdrop: "#0b0907",
    orb1: "#5c3d1e",
    orb2: "#4a2c22",
    orb3: "#3d2f24",
    accent: "#e4be83",
    swatch: "#5c3d1e",
  },
  {
    id: "plum",
    label: "Plum",
    backdrop: "#09070c",
    orb1: "#49296b",
    orb2: "#3b234d",
    orb3: "#592848",
    accent: "#c8b2ff",
    swatch: "#49296b",
  },
];

function sanitizeHex(hex: string | undefined, fallback = "#2a3d85"): string {
  if (!hex) return fallback;
  const trimmed = hex.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = sanitizeHex(hex).slice(1);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    "#" +
    [clampByte(r), clampByte(g), clampByte(b)]
      .map((n) => n.toString(16).padStart(2, "0"))
      .join("")
  );
}

function mixHex(a: string, b: string, bWeight: number): string {
  const [ar, ag, ab] = parseHexRgb(a);
  const [br, bg, bb] = parseHexRgb(b);
  const w = Math.max(0, Math.min(1, bWeight));
  return rgbToHex(ar + (br - ar) * w, ag + (bg - ag) * w, ab + (bb - ab) * w);
}

function hexToRgba(hex: string, alpha: number): string {
  const [r, g, b] = parseHexRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
}

export interface ComputedGlassVars {
  "--backdrop": string;
  "--orb-1": string;
  "--orb-2": string;
  "--orb-3": string;
  "--accent": string;
  "--accent-soft": string;
  "--accent-ring": string;
  "--orb-opacity-1": string;
  "--orb-opacity-2": string;
  "--orb-opacity-3": string;
  "--glass-surface-top": string;
  "--glass-surface-bottom": string;
  "--glass-specular": string;
  "--card-hover-top": string;
  "--card-hover-bottom": string;
  "--card-selected-top": string;
  "--card-selected-bottom": string;
  "--card-drawer-top": string;
  "--card-drawer-bottom": string;
}

export function computeGlassCssVars(
  settings: Pick<AppSettings, "glass_preset" | "glass_tint" | "glass_intensity">
): ComputedGlassVars {
  const intensity = Math.max(
    0,
    Math.min(100, Number.isFinite(settings.glass_intensity) ? settings.glass_intensity : 35)
  );
  const t = intensity / 100;

  let backdrop = "#07090e";
  let orb1 = "#2a3d85";
  let orb2 = "#1c5a63";
  let orb3 = "#4b2c70";
  let accent = "#a9bcff";

  if (settings.glass_preset === "custom") {
    const base = sanitizeHex(settings.glass_tint);
    backdrop = mixHex("#06080c", base, 0.08);
    orb1 = mixHex(base, "#080b12", 0.25);
    orb2 = mixHex(base, "#0a151c", 0.45);
    orb3 = mixHex(base, "#120c1a", 0.35);
    accent = mixHex(base, "#ffffff", 0.65);
  } else {
    const preset =
      GLASS_PRESETS.find((p) => p.id === settings.glass_preset) ?? GLASS_PRESETS[1];
    backdrop = preset.backdrop;
    orb1 = preset.orb1;
    orb2 = preset.orb2;
    orb3 = preset.orb3;
    accent = preset.accent;
  }

  const hoverBase = mixHex(backdrop, orb1, 0.14 + 0.24 * t);
  const selectedBase = mixHex(backdrop, orb1, 0.18 + 0.34 * t);
  const drawerBase = mixHex(hoverBase, "#000000", 0.18);

  return {
    "--backdrop": backdrop,
    "--orb-1": orb1,
    "--orb-2": orb2,
    "--orb-3": orb3,
    "--accent": accent,
    "--accent-soft": hexToRgba(accent, 0.15),
    "--accent-ring": hexToRgba(accent, 0.34),
    "--orb-opacity-1": (0.75 * t).toFixed(3),
    "--orb-opacity-2": (0.6 * t).toFixed(3),
    "--orb-opacity-3": (0.65 * t).toFixed(3),
    "--glass-surface-top": `rgba(255, 255, 255, ${(0.02 + 0.09 * t).toFixed(3)})`,
    "--glass-surface-bottom": `rgba(255, 255, 255, ${(0.01 + 0.025 * t).toFixed(3)})`,
    "--glass-specular": `rgba(255, 255, 255, ${(0.02 + 0.11 * t).toFixed(3)})`,
    "--card-hover-top": hexToRgba(mixHex(hoverBase, "#ffffff", 0.16), 0.9),
    "--card-hover-bottom": hexToRgba(mixHex(hoverBase, "#ffffff", 0.08), 0.88),
    "--card-selected-top": hexToRgba(mixHex(selectedBase, "#ffffff", 0.2), 0.94),
    "--card-selected-bottom": hexToRgba(mixHex(selectedBase, "#ffffff", 0.11), 0.92),
    "--card-drawer-top": hexToRgba(mixHex(drawerBase, "#ffffff", 0.08), 0.62),
    "--card-drawer-bottom": hexToRgba(mixHex(drawerBase, "#000000", 0.15), 0.68),
  };
}

export function applyGlassTheme(
  settings: Pick<AppSettings, "glass_preset" | "glass_tint" | "glass_intensity">
): void {
  if (typeof document === "undefined") return;
  const vars = computeGlassCssVars(settings);
  const root = document.documentElement;
  for (const [key, value] of Object.entries(vars)) {
    root.style.setProperty(key, value);
  }
}

