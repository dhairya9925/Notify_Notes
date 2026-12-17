# Clean Fedora VM & Hardware Verification Checklist

Use this checklist when validating Notify Notes on a fresh Fedora Workstation (GNOME on Wayland) VM or laptop.

## 1. Install Prerequisites & Build
- [ ] Install system packages: `webkit2gtk4.1-devel`, `gtk3-devel`, `librsvg2-devel`, `libayatana-appindicator-gtk3-devel`, `sqlite-devel`, `openssl-devel`
- [ ] Run `cargo test --workspace` (all Rust unit/clock/SIGKILL/backup/STT tests pass)
- [ ] Run `pnpm build && pnpm test` (all frontend builds and Vitest tests pass)
- [ ] Run `python3 scripts/benchmark_and_check.py` (daemon RSS, startup latency, and JS bundle budgets pass)

## 2. Login Autostart & Resource Verification
- [ ] Enable background service: `systemctl --user enable --now notify-notes-daemon.service`
- [ ] Verify daemon RSS stays in budget (`ps -o rss,comm -C notify-notes-daemon`)
- [ ] Close main UI window (with `keep_warm_on_close = false`) and verify WebKitGTK process exits while daemon stays running

## 3. Real Suspend / Hibernate / Reboot Catch-Up Test
- [ ] Add a reminder due in 2 minutes:
      `notesapp add "Test suspend catch-up" --remind-at "<UTC+2m>"`
- [ ] Suspend the VM/laptop (`systemctl suspend`) or power off for 3 minutes
- [ ] Resume/log back in and unlock GNOME
- [ ] Verify notification banner appears immediately showing lateness (`due X min ago`) with **Done**, **Snooze 10 min**, **Snooze 1 h**, and **Open** buttons
- [ ] Verify clicking **Done** marks the reminder acknowledged in `notesapp missed`

## 4. Wayland Global Shortcut & Detail Popup Behaviour
- [ ] Register `<Super><Alt>n` in Settings -> press shortcut from another app -> Notify Notes raises and focuses; press again -> hides
- [ ] Open a note popup -> click dimmed backdrop (autosaves & closes), open another -> click a different row (autosaves & swaps), `Alt+Tab` to Terminal -> popup remains open

