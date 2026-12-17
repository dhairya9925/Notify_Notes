# Notify Notes

> A fast, lightweight desktop notes and reminders app built specifically for **Fedora Linux (GNOME on Wayland)** — designed so you never miss a reminder, write comfortably in Markdown, and keep safe backups in your own Google Drive.

**Project Status:** **All 6 phases implemented & verified** (Reliable Core, Desktop UI, Google Drive Backup & Export, Excalidraw & Mermaid & Keybindings Importer, Optional Voice Typing, and RPM/Flatpak Packaging). See [Design Specification v3](./Notes_App_Understanding_and_Design_v3.pdf).

---

## What Notify Notes Does (In Plain English)

- **Instant Capture & Clean List:** Keep a clutter-free list of your notes and tasks showing only the title, due date, reminder time, tags, and checklist progress (`3/7`). Click any item to open a clean pop-up editor right over the list.
- **Reminders You Can Trust:** A tiny background service watches your reminders without draining battery. If your laptop was asleep, hibernated, or turned off when a reminder was due, Notify Notes catches up the moment you log in or wake your computer and shows you what you missed (with **Done**, **Snooze**, and **Open** buttons).
- **Comfortable Writing:** Write in Markdown with familiar VS Code-style keyboard shortcuts (like copying or moving lines, multi-cursor, and wrapping selected text in quotes or brackets), plus quick templates (`Meeting`, `Daily`, `Bug`).
- **Drawings & Diagrams:** Sketch directly inside a note with a built-in Excalidraw whiteboard canvas or add inline Mermaid diagrams in plain text.
- **Private Google Drive Backup:** Automatically saves encrypted, versioned backups into a `"Notes App Backups"` folder in your Google Drive — and lets you restore them easily inside the app, or export/import plain Markdown & JSON locally.
- **Optional Voice Typing:** Dictate notes hands-free using an OpenAI-compatible online speech-to-text API key of your choice (off by default).

---

## Important Things to Know on Fedora (Wayland)

Because Fedora Workstation uses GNOME on Wayland for security, three behaviours work slightly differently than on older systems:

1. **Keyboard Shortcut Brings the App to Front:** Pressing your shortcut brings Notify Notes forward and focuses it (or hides it if it is already open). Apps cannot force themselves permanently on top of all other windows.
2. **Starts When You Log In:** If enabled in Settings, the lightweight background reminder service starts automatically right after you log into Fedora (nothing runs before login).
3. **Never Wakes a Sleeping Laptop:** Notify Notes will never wake your laptop in a bag. Reminders due while the computer is off or asleep appear immediately when you wake up or log back in.

---

## Getting Started (Quick Start)

Everything needed to build and run Notify Notes is kept **strictly inside this project folder** (`.local-deps/` and `node_modules/`) so nothing clutters your system and everything can be removed cleanly later with one command.

### 1. What You Need
- **Operating System:** Fedora Linux (Workstation Edition with GNOME on Wayland recommended; tested on Fedora 44).
- **Pre-installed tools:** `git`, `dnf`, `gcc`, `nodejs`, and `curl` (standard on Fedora Workstation).
- **Internet Connection:** Needed only during initial dependency install (or when using optional Google Drive backup / online voice typing).

### 2. Install, Build, Run, and Uninstall (One Command Each)

Open **Terminal** (`Super` -> type `Terminal` -> press `Enter`):

```bash
git clone https://github.com/dhairya9925/Notify_Notes.git
cd Notify_Notes
```

Then use the four lifecycle commands from inside the project folder:

1. **Install all dependencies inside the project folder** (Fedora GTK/WebKitGTK dev libraries, Rust toolchain + crates, and pnpm/Node packages):
   ```bash
   ./notify-notes.sh install
   ```

2. **Build the app** (frontend UI, background reminder daemon, CLI tool, and Tauri 2 desktop app):
   ```bash
   ./notify-notes.sh build
   ```

3. **Run Notify Notes:**
   ```bash
   ./notify-notes.sh run
   ```

4. **Uninstall everything cleanly later:**
   ```bash
   ./notify-notes.sh uninstall
   ```
   > By default, `./notify-notes.sh uninstall` keeps your personal notes and settings in `~/.local/share/notify-notes` and `~/.config/notify-notes`. Add `--purge-data` if you want to delete your saved notes and settings as well:
   > ```bash
   > ./notify-notes.sh uninstall --purge-data
   > ```

### 3. Optional: Background Autostart (`systemd`), CLI, & Tests

**Start the reminder daemon automatically on login (`systemd --user`):**

```bash
mkdir -p ~/.config/systemd/user
cp systemd/notify-notes-daemon.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now notify-notes-daemon.service
```

**Manage notes & reminders from the terminal (`notesapp`):**

```bash
notesapp status
notesapp add "Stretch break" --remind-at "2026-12-18T09:00:00+05:30" --timezone "Asia/Kolkata" --rrule "FREQ=DAILY;INTERVAL=1"
notesapp list
notesapp missed
```

**Run the automated test suites (Rust reliability tests + frontend UI tests):**

```bash
source .local-deps/env.sh
cargo test --offline --workspace
pnpm test
```

### 5. Google Drive Backup Setup (Phase 3 — Optional)

To back up encrypted snapshots to a visible `"Notes App Backups"` folder in your Google Drive:

1. Open [console.cloud.google.com](https://console.cloud.google.com) and create a project (e.g., **Notify Notes**).
2. Under **APIs & Services → Library**, search for **Google Drive API** and click **Enable**.
3. Open **Google Auth Platform / OAuth consent screen**, choose **External**, fill in your app name and email, and save.
4. Under **Data Access / Scopes**, add only `https://www.googleapis.com/auth/drive.file` (Notify Notes can only access its own backup files, not your entire Drive).
5. Under **Audience**, add your Google email and click **Publish app** to move it to **Production** (apps left in Testing mode expire login tokens every 7 days).
6. Under **Credentials → Create Credentials → OAuth client ID**, choose **Desktop app** and download the `.json` file (**keep it private; never share or commit it**).
7. Inside Notify Notes, open **Backup & Restore**, set your encryption passphrase (stored in GNOME Keyring), import the `.json` file, and click **Sign In with Google**.

> You can also export or import everything locally without Google Drive using **Export to Folder (Markdown + JSON)** or `notesapp export-folder <dir>`.

### 6. Packaging & Benchmarks (Phase 6)

- **Fedora RPM Spec:** [packaging/rpm/notify-notes.spec](./packaging/rpm/notify-notes.spec)
- **Flatpak Manifest:** [packaging/flatpak/io.github.dhairya9925.notifynotes.yml](./packaging/flatpak/io.github.dhairya9925.notifynotes.yml)
- **Desktop Integration:** `.desktop`, SVG icon, and AppStream metainfo under [packaging/](./packaging)
- **Clean Fedora VM Checklist:** [packaging/verify_fedora_vm.md](./packaging/verify_fedora_vm.md)

**Measured Resource Footprint (Fedora Linux 44, release build):**

| Metric | Measured Result | Budget |
| :--- | :--- | :--- |
| Core daemon cold startup | `27.5 ms` | `<= 1000 ms` |
| Core daemon idle memory (`VmRSS`) | `12.40 MiB` | `<= 25 MiB` |
| UI initial JS entry bundle | `292.3 KiB` (`86.1 KiB` gzip) | `<= 350 KiB` (`<= 110 KiB` gzip) |

Run the automated benchmark & regression check anytime:

```bash
python3 scripts/benchmark_and_check.py
```

---

## Development Roadmap

Notify Notes is being built carefully in six phases so the core reminder system is thoroughly tested before adding extras:

| Phase | What Gets Built | Status |
| :--- | :--- | :--- |
| **Phase 1: Reliable Core** | Background reminder service, crash-safe SQLite database, autosave, local rolling snapshots, 30-day Trash, missed-reminders catch-up on login/resume, GNOME notifications (`Done` / `Snooze` / `Open`), `systemd` login autostart, simulated-clock & crash tests | **Completed** |
| **Phase 2: Main Experience** | Main list window, single pop-up editor, global shortcut, quick-capture bar (`"Pay rent tomorrow 6pm"`), note templates, CodeMirror editor with VS Code shortcuts, full-text search, tags & pins, Settings | **Completed** |
| **Phase 3: Backup & Export** | Google Drive backup (encrypted snapshots in `"Notes App Backups"`), in-app Restore, export/import to plain Markdown & JSON | **Completed** |
| **Phase 4: Creative** | Embedded Excalidraw whiteboard canvas, inline Mermaid diagrams, VS Code `keybindings.json` importer | **Completed** |
| **Phase 5: Voice Typing** | Optional online speech-to-text dictation (OpenAI-compatible API, off by default) | **Completed** |
| **Phase 6: Polish & Packaging** | Visual & accessibility audit, memory benchmarks, `.rpm` and Flatpak installers, clean Fedora VM test | **Completed** |

---

## Privacy & Data Safety

- **Your notes stay on your computer** by default. There is zero telemetry or tracking.
- **Passwords, API keys, and Google tokens** are stored in Fedora's built-in **GNOME Keyring**, never in plain text files.
- **Google Drive backups (Phase 3)** only request permission for the files Notify Notes creates itself (`drive.file`), and are encrypted with your passphrase by default before leaving your computer.

---

## For Contributors

Please read [AGENTS.md](./AGENTS.md) before making changes. It documents the architecture, UI/UX standards, testing requirements (including simulated-clock and fault-injection tests), and repository rules.

