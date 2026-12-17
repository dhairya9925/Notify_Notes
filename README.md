# Notify Notes

> A fast, lightweight desktop notes and reminders app built specifically for **Fedora Linux (GNOME on Wayland)** — designed so you never miss a reminder, write comfortably in Markdown, and keep safe backups in your own Google Drive.

**Project Status:** **All 6 phases implemented & verified** (Reliable Core, Desktop UI, Google Drive Backup & Export, Excalidraw & Mermaid & Keybindings Importer, Optional Voice Typing, and RPM/Flatpak Packaging). See [Design Specification v3](./Notes_App_Understanding_and_Design_v3.pdf).

---

## What Notify Notes Does (In Plain English)

- **Instant Capture & Clean List:** Keep a clutter-free list of your notes and tasks showing only the title, due date, reminder time, tags, and checklist progress (`3/7`). Click any item to open a clean pop-up editor right over the list.
- **Reminders You Can Trust:** A tiny background service watches your reminders without draining battery. If your laptop was asleep, hibernated, or turned off when a reminder was due, Notify Notes catches up the moment you log in or wake your computer and shows you what you missed (with **Done**, **Snooze**, and **Open** buttons).
- **Comfortable Writing:** Write in Markdown with familiar VS Code-style keyboard shortcuts (like copying or moving lines, multi-cursor, and wrapping selected text in quotes or brackets), plus quick templates (`Meeting`, `Daily`, `Bug`).
- **Drawings & Diagrams (Upcoming):** Sketch directly inside a note with a built-in whiteboard canvas or add Mermaid diagrams in plain text.
- **Private Google Drive Backup (Upcoming):** Automatically saves encrypted, versioned backups into a `"Notes App Backups"` folder in your Google Drive — and lets you restore them easily inside the app.
- **Optional Voice Typing (Upcoming):** Dictate notes hands-free using an online speech-to-text API key of your choice (off by default).

---

## Important Things to Know on Fedora (Wayland)

Because Fedora Workstation uses GNOME on Wayland for security, three behaviours work slightly differently than on older systems:

1. **Keyboard Shortcut Brings the App to Front:** Pressing your shortcut brings Notify Notes forward and focuses it (or hides it if it is already open). Apps cannot force themselves permanently on top of all other windows.
2. **Starts When You Log In:** If enabled in Settings, the lightweight background reminder service starts automatically right after you log into Fedora (nothing runs before login).
3. **Never Wakes a Sleeping Laptop:** Notify Notes will never wake your laptop in a bag. Reminders due while the computer is off or asleep appear immediately when you wake up or log back in.

---

## Getting Started (Setup Guide)

> **Note:** Pre-built one-click installer packages (`.rpm` and Flatpak) will be provided in **Phase 6**. Until then, you can prepare your Fedora computer using the simple steps below to run or build Notify Notes from source as each phase is released.

### 1. What You Need
- **Operating System:** Fedora Linux (Workstation Edition with GNOME on Wayland recommended; tested on Fedora 44).
- **Internet Connection:** Needed only for installing tools, building the app, or using optional Google Drive backup / online voice typing.

### 2. One-Time Computer Setup (Copy & Paste in Terminal)

Open the **Terminal** app on Fedora (press the `Super` key, type `Terminal`, and press `Enter`), then run these steps one by one:

#### Step A: Download this project
If you do not already have the project folder on your computer:

```bash
git clone https://github.com/dhairya9925/Notify_Notes.git
cd Notify_Notes
```

#### Step B: Install Fedora system libraries needed by the app
Fedora needs a few standard system packages so the app window, notifications, and secure password storage (GNOME Keyring) work properly. Enter your login password when asked:

```bash
sudo dnf install -y \
  gcc gcc-c++ make pkgconf-pkg-config \
  webkit2gtk4.1-devel gtk3-devel libayatana-appindicator-gtk3-devel \
  librsvg2-devel openssl-devel sqlite-devel libsecret-devel
```

#### Step C: Install Rust (powers the fast background reminder service)
Run this command and press `Enter` when it asks how to proceed (the default option `1` is right):

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

After it finishes, reload your terminal settings:

```bash
source "$HOME/.cargo/env"
```

#### Step D: Install Node.js and pnpm (powers the visual interface)
If Node.js or `pnpm` are not installed yet:

```bash
sudo dnf install -y nodejs
npm install -g pnpm
```

You can verify everything is ready by running:

```bash
rustc --version && cargo --version && node --version && pnpm --version
```

### 3. Build & Run Phase 1 (Background Reminder Service & CLI)

Once the one-time setup above is complete, build the reminder service (`notify-notes-daemon`) and command-line tool (`notesapp`):

```bash
cargo build --release
```

Install the binaries for your user account:

```bash
mkdir -p ~/.local/bin
cp target/release/notify-notes-daemon target/release/notesapp ~/.local/bin/
```

Start the background service manually to test it:

```bash
~/.local/bin/notify-notes-daemon
```

Or enable it to start automatically every time you log into Fedora (`systemd --user`):

```bash
mkdir -p ~/.config/systemd/user
cp systemd/notify-notes-daemon.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now notify-notes-daemon.service
```

Then open a second Terminal tab and try adding a note or reminder:

```bash
notesapp status
notesapp add "Stretch break" --remind-at "2026-12-18T09:00:00+05:30" --timezone "Asia/Kolkata" --rrule "FREQ=DAILY;INTERVAL=1"
notesapp list
notesapp missed
```

To run the automated reliability test suite (simulated clock, DST, catch-up, and `SIGKILL` recovery):

```bash
cargo test --workspace
```

### 4. Build & Run the Desktop App (Phase 2)

After installing the Fedora libraries in Step B and Node.js/`pnpm` in Step D:

```bash
pnpm install
pnpm build
pnpm test
cargo tauri dev   # or build the desktop binary inside src-tauri/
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

