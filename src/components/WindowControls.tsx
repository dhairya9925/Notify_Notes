import { getCurrentWindow } from "@tauri-apps/api/window";

interface WindowControlsProps {
  showMaximize?: boolean;
}

function withTauriWindow(action: (win: ReturnType<typeof getCurrentWindow>) => Promise<void>) {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
    return;
  }
  void action(getCurrentWindow()).catch(() => {
    // Compositor may block or override window operations
  });
}

/** Minimal CSS-drawn window controls for frameless mode (`decorations: false`). */
export function WindowControls({ showMaximize = true }: WindowControlsProps) {
  return (
    <div className="win-ctrl-group" role="group" aria-label="Window controls">
      <button
        type="button"
        className="win-ctrl-btn win-ctrl-minimize"
        aria-label="Minimize window"
        title="Minimize"
        onClick={() => withTauriWindow((win) => win.minimize())}
      />
      {showMaximize && (
        <button
          type="button"
          className="win-ctrl-btn win-ctrl-maximize"
          aria-label="Maximize or restore window"
          title="Maximize"
          onClick={() => withTauriWindow((win) => win.toggleMaximize())}
        />
      )}
      <button
        type="button"
        className="win-ctrl-btn win-ctrl-close"
        aria-label="Close window"
        title="Close"
        onClick={() => withTauriWindow((win) => win.close())}
      />
    </div>
  );
}

