# Main Workspace & Detail Popup — Design Override

Overrides [MASTER.md](../MASTER.md) for GNOME on Wayland desktop integration (`Notify Notes`, Design v3).

## Desktop Native Overrides

1. **Typography (Zero External Font Downloads)**:
   - UI Chrome: `system-ui, -apple-system, "Cantarell", "Noto Sans", sans-serif`
   - Markdown Body: `system-ui, -apple-system, "Cantarell", sans-serif` (readable proportional font, max line length `< 75ch`)
   - Code / Shortcuts: `ui-monospace, "JetBrains Mono", "Source Code Pro", monospace`
2. **GNOME Light & Dark Surfaces (WCAG AA >= 4.5:1)**:
   - Light mode: Background `#F6F7F8`, Elevated Surface `#FFFFFF`, Subtle Surface `#EEF1F4`, Foreground `#1A202C`, Muted Foreground `#4A5568`, Border `#D6DCE2`, Primary `#0F766E` (`#FFFFFF` on primary, contrast 5.4:1), Overdue/Destructive `#C53030`, Warning `#B7791F`.
   - Dark mode: Background `#1B1C20`, Elevated Surface `#24252B`, Subtle Surface `#2D2F37`, Foreground `#F1F5F9`, Muted Foreground `#9CA3AF`, Border `#383A44`, Primary `#2DD4BF` (`#0B1413` on primary, contrast 10.6:1), Overdue/Destructive `#F87171`, Warning `#FBBF24`.
3. **Layout & Density**:
   - App Shell: Compact left sidebar (`Today`, `Upcoming`, `Someday`, `Done`, `Missed`, `Trash`, plus tag filters) + main virtualised list (`36–44 px` rows).
   - Single In-Window Detail Popup: Centered modal (`~72%` width, max `920 px`, expand toggle to `100%`) over a dimmed backdrop (`rgba(0,0,0,0.45)`). Outside-click or `Esc` autosaves & closes; clicking another row autosaves & swaps; `Alt+Tab` does not close.
4. **Motion & Accessibility**:
   - Explicit properties only (`opacity`, `transform`, `background-color`, `border-color`) — never `transition: all`.
   - Duration: `150 ms` enter, `120 ms` exit, disabled under `prefers-reduced-motion: reduce`.
   - Visible `:focus-visible` ring (`2 px solid var(--color-ring)`), `44 px` minimum interactive target on action buttons where practical, Orca `aria-label` on every icon button, status always paired with icon + text label (never colour alone).

