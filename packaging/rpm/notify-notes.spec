Name:           notify-notes
Version:        0.1.0
Release:        1%{?dist}
Summary:        Crash-safe notes, Markdown editor, and reliable reminders for Fedora GNOME

License:        MIT
URL:            https://github.com/dhairya9925/Notify_Notes
Source0:        %{name}-%{version}.tar.gz

BuildRequires:  cargo
BuildRequires:  rust
BuildRequires:  gcc
BuildRequires:  gcc-c++
BuildRequires:  pkgconf-pkg-config
BuildRequires:  nodejs
BuildRequires:  sqlite-devel
BuildRequires:  openssl-devel
BuildRequires:  webkit2gtk4.1-devel
BuildRequires:  gtk3-devel
BuildRequires:  librsvg2-devel
BuildRequires:  libayatana-appindicator-gtk3-devel

Requires:       webkit2gtk4.1
Requires:       gtk3
Requires:       systemd

%description
Notify Notes splits an always-on Rust reminder daemon (timerfd, logind
PrepareForSleep, D-Bus notifications, SQLite WAL + FTS5) from an on-demand
Tauri 2 desktop UI with CodeMirror 6, Excalidraw, Mermaid, and encrypted
Google Drive backups.

%prep
%autosetup

%build
pnpm install --frozen-lockfile
pnpm build
cargo build --release --locked --workspace
cargo build --release --locked --manifest-path src-tauri/Cargo.toml

%install
install -Dm755 target/release/notify-notes-daemon %{buildroot}%{_bindir}/notify-notes-daemon
install -Dm755 target/release/notesapp %{buildroot}%{_bindir}/notesapp
install -Dm755 src-tauri/target/release/notify-notes-ui %{buildroot}%{_bindir}/notify-notes-ui
install -Dm644 systemd/notify-notes-daemon.service %{buildroot}%{_userunitdir}/notify-notes-daemon.service
install -Dm644 packaging/io.github.dhairya9925.notifynotes.desktop %{buildroot}%{_datadir}/applications/io.github.dhairya9925.notifynotes.desktop
install -Dm644 packaging/io.github.dhairya9925.notifynotes.metainfo.xml %{buildroot}%{_datadir}/metainfo/io.github.dhairya9925.notifynotes.metainfo.xml
install -Dm644 packaging/io.github.dhairya9925.notifynotes.svg %{buildroot}%{_datadir}/icons/hicolor/scalable/apps/io.github.dhairya9925.notifynotes.svg

%files
%license LICENSE*
%doc README.md
%{_bindir}/notify-notes-daemon
%{_bindir}/notesapp
%{_bindir}/notify-notes-ui
%{_userunitdir}/notify-notes-daemon.service
%{_datadir}/applications/io.github.dhairya9925.notifynotes.desktop
%{_datadir}/metainfo/io.github.dhairya9925.notifynotes.metainfo.xml
%{_datadir}/icons/hicolor/scalable/apps/io.github.dhairya9925.notifynotes.svg

