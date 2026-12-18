# AGENTS.md — Notify Notes

Project instructions, architectural decisions, and workflow rules for **Notify Notes** (`https://github.com/dhairya9925/Notify_Notes`).

Primary design specification: [Notes_App_Understanding_and_Design_v3.pdf](./Notes_App_Understanding_and_Design_v3.pdf) (Revision 3 — finalized requirements and decisions; supersedes the earlier draft `Notes_App_Understanding_and_Design.pdf`).

---

## 1. Mandatory Repository & Workflow Rules

These rules are non-negotiable and apply to every change in this repository:

1. **Git Version Control & Commit Workflow**
   - Maintain clean git history with clear, descriptive commit messages (Conventional Commits style: `feat:`, `fix:`, `docs:`, `chore:`, `test:`, `refactor:`).
   - **Do NOT auto-commit or ask to commit after making changes.** Instead, provide a ready-to-use Conventional Commits message summarizing the changes done (only run `git commit` or `git push` when the user explicitly asks).
   - Never force-push or rewrite shared history on `main` without explicit user approval.
2. **README Maintenance**
   - Keep `README.md` clear, well-structured, and easy to follow even for a non-technical Fedora user (plain-language setup, usage, and troubleshooting).
   - **Only update `README.md` when there is a significant change** (new user-facing feature, architecture/dependency change, or updated setup/build/install steps). Do not edit `README.md` for routine refactors, internal cleanups, or minor bugfixes.
3. **`.gitignore` Discipline & Public Repo Safety**
   - **This is a PUBLIC repository.** Never commit or push secrets, API keys, tokens, or Google OAuth `client_secret*.json` / credential files.
   - Keep `.gitignore` updated so temporary files, one-time seed files, local databases (`*.db`, `*.db-wal`, `*.db-shm`), build outputs (`target/`, `node_modules/`, `dist/`, `*.rpm`, `*.flatpak`), and any system- or application-generated files are excluded from git.
4. **Evidence-Backed Verification**
   - Only report tests, builds, memory measurements, or behaviours as working after running and observing them directly after the final edit.

---

## 2. Target Platform & Locked Decisions

Observed target machine: **Fedora Linux 44 (Workstation Edition)**, **GNOME on Wayland**.

| Topic | Finalized Decision (from Design v3) |
| :--- | :--- |
| **Desktop target** | GNOME on Wayland (Fedora Workstation) |
| **App framework** | **Tauri 2** (Rust core + lightweight web UI styled to match GNOME) |
| **Domain model** | **Unified item type**: every note can optionally have a due time, one or more reminders, status, tags, pin state, and Markdown checklists |
| **Global shortcut** | Toggle show/focus or hide (`xdg-desktop-portal` GlobalShortcuts on GNOME 48+, with GNOME custom keybinding fallback `notesapp --toggle`). **No always-on-top** |
| **Detail popup** | **One web-style popup inside the main window** with dimmed backdrop (outside-click or `Esc` autosaves & closes; clicking another item autosaves & swaps; `Alt+Tab` does not close it) |
| **Editor engine** | **CodeMirror 6** (NO Monaco, NO VS Code visual chrome) + custom VS Code-style keymap, surround-selection, auto-close pairs, and `keybindings.json` importer |
| **Reminders** | Multiple reminders per item, snooze, iCalendar `RRULE` recurrence (fixed schedule & after-completion, no pile-ups). **Never wakes laptop from sleep**; missed items fire immediately on login/resume |
| **Autosave & safety** | Autosave ~1 s after typing pause, on item swap, close, and focus loss; SQLite WAL + full sync for reminder state; single-writer daemon; local rolling snapshots; 30-day Trash |
| **Backup vs sync** | **Backup only, single device** (two-way sync out of scope). Google Drive OAuth in Production mode with narrow `drive.file` scope, visible `"Notes App Backups"` folder, optional AES-256-GCM passphrase encryption (on by default) |
| **Drawings & diagrams** | Embedded **Excalidraw** (MIT) whiteboard canvas (JSON + SVG preview, image blobs stored separately) + inline **Mermaid** diagrams (Phase 4) |
| **Voice typing** | **Optional, off by default, thin last phase (Phase 5)**: online OpenAI-compatible `/v1/audio/transcriptions` client with VAD silence trimming. **Local Whisper models are out of scope** |
| **Audience** | Personal use first, structured cleanly to be publishable later (RPM / Flatpak) |

---

## 3. Two-Process Architecture

Split the application into two decoupled processes for crash safety, reminder reliability, and low idle memory:

```
┌────────────────────────────────────────┐        ┌──────────────────────────────────────────┐
│ UI Process (Tauri 2 + WebKitGTK)       │        │ Core Daemon (Rust, systemd --user)       │
│ On-demand; exits/destroys UI on close  │◄─ IPC ─┤ Always-on (optional login autostart)     │
│                                        │(socket)│                                          │
│ - Main list (virtualised, compact)     │        │ - Reminder scheduler (timerfd, 0% idle)    │
│ - Single in-window detail popup        │        │ - logind PrepareForSleep + startup scan  │
│ - Quick capture (NL date parser)       │        │ - D-Bus notifications (Done/Snooze/Open) │
│ - Settings & Restore UI                │        │ - Backup worker (Drive + local export)   │
└────────────────────────────────────────┘        │ - Single SQLite writer (WAL + FTS5)        │
                                                  └──────────────────────────────────────────┘
```

### Key Architectural Invariants
- **Single-writer rule**: ONLY the core daemon writes to the SQLite database. The UI talks to the daemon over a local Unix socket (`$XDG_RUNTIME_DIR`).
- **Event-driven scheduling**: Zero polling loops. The daemon sleeps on a Linux `timerfd` (`TFD_TIMER_CANCEL_ON_SET` / clock-change awareness) set to the next UTC reminder timestamp, listens to `org.freedesktop.login1.Manager.PrepareForSleep` on D-Bus, and runs a catch-up scan on startup.
- **At-least-once delivery**: Mark a reminder `fired` only *after* D-Bus notification handoff succeeds. Group multiple overdue items into one catch-up digest notification plus an in-app **Missed** list showing how late each item is.
- **Low resource budget**:
  - Core daemon idle memory target: ~5–15 MB.
  - UI process target while open: ~100–200 MB (destroyed on close by default; optional "keep warm" setting).
  - Lazy-load CodeMirror extensions, Excalidraw, Mermaid, and voice UI only when first opened.
- **Security & privacy**:
  - Secrets (Google OAuth refresh token, STT API key, backup passphrase hash) MUST live in the system keyring (**GNOME Keyring / Secret Service**), never in plaintext config files.
  - Strict Content-Security-Policy (CSP) in Tauri; sanitize all rendered Markdown HTML; minimum Tauri capabilities per window.
  - Zero telemetry; network calls occur only for user-enabled features (Google Drive backup, online STT).

---

## 4. UI/UX & Design Guidelines

Before building UI screens, generate and persist a dedicated design system (semantic colour tokens, typography scale, 8 px spacing grid, component specs) following the `ui-ux-pro-max` and `frontend-design` skills, and audit finished screens against `web-design-guidelines`:

- **Look & feel**: Calm, GNOME-native productivity style; follows system light/dark mode and accent colour; system UI font for chrome, readable proportional font for Markdown, monospace font for code.
- **Density & layout**: Compact list rows (~36–44 px) showing title, due date, reminder time, status dot + icon/label (never colour alone), tags, and checklist progress (`3/7`). Sections: **Today**, **Upcoming**, **Someday**, **Done**, **Missed**.
- **Keyboard-first**: Every action reachable via keyboard, visible focus rings, Command Palette (`Ctrl+Shift+P`), Quick Open (`Ctrl+P`), Global FTS5 Search (`Ctrl+K`), Shortcut Cheat-Sheet (`Ctrl+K Ctrl+S`).
- **Accessibility & motion**: WCAG AA contrast (4.5:1) in both themes, Orca screen-reader labels on all controls, 44 px minimum touch targets, short transitions (150–250 ms) respecting `prefers-reduced-motion`, undo toasts instead of confirmation dialogs.

---

## 5. Phased Delivery Plan

Build and verify strictly in phases so the reminder core is rock-solid before adding surface area:

1. **Phase 1 — Reliable Core**: Rust workspace, daemon binary, SQLite store (WAL, FTS5, versioned transactional migrations with pre-migration backups, autosave, rolling local snapshots, 30-day Trash), `timerfd` scheduler + `PrepareForSleep` + startup catch-up, Missed-reminders inbox, D-Bus notifications (`Done`, `Snooze 10m`, `Snooze 1h`, `Open`), `systemd --user` service, simulated-clock & `SIGKILL` fault-injection test suite.
2. **Phase 2 — Main Experience**: Tauri 2 shell, virtualised main list, single in-window detail popup, global shortcut (portal + fallback), quick-capture input with natural-language date parser + live preview, plain `.md` note templates (`Meeting`, `Daily`, `Bug`), CodeMirror 6 with VS Code keymap & surround behaviour, tags/pins/FTS5 search, Settings.
3. **Phase 3 — Backup**: Google Drive OAuth (PKCE loopback, `drive.file`, Production mode), encrypted (`AES-256-GCM`) versioned snapshots in `"Notes App Backups"`, restore screen (checksum verification + pre-restore safety snapshot), open Markdown+JSON export/import.
4. **Phase 4 — Creative**: Lazy-loaded Excalidraw whiteboard canvas (JSON + SVG preview + separate image blobs), inline Mermaid diagrams, lenient VS Code `keybindings.json` importer with unmapped/conflict report.
5. **Phase 5 — Voice (Optional)**: Thin OpenAI-compatible online STT client (`/v1/audio/transcriptions`), VAD silence trimming, toggleable shortcut & recording indicator, off by default.
6. **Phase 6 — Polish & Packaging**: Design-system & accessibility audit, memory/startup benchmarks with regression checks, RPM & Flatpak packaging, clean Fedora VM verification, final docs.

---

## 6. Engineering & Testing Standards

- **Rust daemon quality**: Avoid `.unwrap()` / `.expect()` in daemon production code; propagate typed errors cleanly, log structured events to `journald`, and enforce idempotent reminder/backup/migration operations.
- **No duplicate logic**: Extract shared domain types (items, reminders, RRULE, IPC protocol) into a shared Rust crate within a Cargo workspace so daemon, CLI/helper, and Tauri backend never drift.
- **Required test coverage**:
  - **Simulated clock harness**: Jump forward, backward (NTP/TZ), across DST boundaries, and across multi-day suspend/hibernate; assert exact firing and catch-up digest behaviour.
  - **Fault injection**: Kill daemon with `SIGKILL` mid-write and mid-notification; verify SQLite integrity check passes and zero reminders/notes are lost.
  - **Property-based & parser tests**: `RRULE` recurrence edge cases, natural-language date parser, Markdown sanitization, and `keybindings.json` comment-tolerant parsing.

