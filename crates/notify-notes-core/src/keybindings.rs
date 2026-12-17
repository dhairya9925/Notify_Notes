use serde::{Deserialize, Serialize};

use crate::error::CoreError;

#[derive(Debug, Clone, Deserialize)]
struct RawVscodeKeybinding {
    key: Option<String>,
    command: Option<String>,
}

/// A mapped VS Code editor shortcut translated to a Notify Notes / CodeMirror command.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MappedKeybinding {
    pub vscode_command: String,
    pub editor_action: String,
    pub raw_key: String,
    pub codemirror_key: String,
    pub has_desktop_conflict: bool,
    pub conflict_reason: Option<String>,
    pub enabled: bool,
}

/// A command from `keybindings.json` that cannot be mapped (e.g. VS Code terminal/debugger).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UnmappedKeybinding {
    pub raw_key: String,
    pub vscode_command: String,
    pub reason: String,
}

/// Complete report returned when importing VS Code `keybindings.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeybindingsImportReport {
    pub mapped: Vec<MappedKeybinding>,
    pub unmapped: Vec<UnmappedKeybinding>,
    pub conflicts_count: usize,
}

/// Strips `//` line comments, `/* ... */` block comments, and trailing commas
/// outside JSON strings so VS Code `keybindings.json` parses leniently.
pub fn strip_jsonc_comments_and_trailing_commas(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut no_comments = String::with_capacity(input.len());
    let mut i = 0usize;
    let mut in_string = false;
    let mut escaped = false;

    while i < chars.len() {
        let c = chars[i];
        if in_string {
            no_comments.push(c);
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                in_string = false;
            }
            i += 1;
            continue;
        }

        if c == '"' {
            in_string = true;
            no_comments.push(c);
            i += 1;
            continue;
        }

        if c == '/' && i + 1 < chars.len() && chars[i + 1] == '/' {
            i += 2;
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }

        if c == '/' && i + 1 < chars.len() && chars[i + 1] == '*' {
            i += 2;
            while i + 1 < chars.len() && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i = (i + 2).min(chars.len());
            continue;
        }

        no_comments.push(c);
        i += 1;
    }

    // Second pass: remove trailing commas before `]` or `}` outside string literals.
    let c2: Vec<char> = no_comments.chars().collect();
    let mut out = String::with_capacity(c2.len());
    in_string = false;
    escaped = false;
    let mut j = 0usize;

    while j < c2.len() {
        let c = c2[j];
        if in_string {
            out.push(c);
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                in_string = false;
            }
            j += 1;
            continue;
        }

        if c == '"' {
            in_string = true;
            out.push(c);
            j += 1;
            continue;
        }

        if c == ',' {
            let mut k = j + 1;
            while k < c2.len() && c2[k].is_whitespace() {
                k += 1;
            }
            if k < c2.len() && (c2[k] == ']' || c2[k] == '}') {
                j += 1;
                continue;
            }
        }

        out.push(c);
        j += 1;
    }

    out
}

/// Parses a VS Code `keybindings.json` document leniently and produces a detailed
/// mapped / unmapped / conflict report.
pub fn parse_vscode_keybindings(raw_jsonc: &str) -> Result<KeybindingsImportReport, CoreError> {
    let cleaned = strip_jsonc_comments_and_trailing_commas(raw_jsonc);
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return Ok(KeybindingsImportReport {
            mapped: Vec::new(),
            unmapped: Vec::new(),
            conflicts_count: 0,
        });
    }

    let entries: Vec<RawVscodeKeybinding> = serde_json::from_str(trimmed)
        .map_err(|e| CoreError::Validation(format!("invalid keybindings.json: {e}")))?;

    let mut mapped = Vec::new();
    let mut unmapped = Vec::new();
    let mut conflicts_count = 0usize;

    for entry in entries {
        let raw_key = entry.key.unwrap_or_default().trim().to_string();
        let raw_cmd = entry.command.unwrap_or_default().trim().to_string();
        if raw_key.is_empty() || raw_cmd.is_empty() {
            continue;
        }

        if raw_cmd.starts_with('-') {
            unmapped.push(UnmappedKeybinding {
                raw_key,
                vscode_command: raw_cmd,
                reason: "Unbind rule ('-command') noted; default bindings remain active".to_string(),
            });
            continue;
        }

        if let Some(editor_action) = map_vscode_command(&raw_cmd) {
            let codemirror_key = to_codemirror_key(&raw_key);
            let conflict_reason = detect_gnome_conflict(&raw_key);
            let has_desktop_conflict = conflict_reason.is_some();
            if has_desktop_conflict {
                conflicts_count += 1;
            }
            mapped.push(MappedKeybinding {
                vscode_command: raw_cmd,
                editor_action: editor_action.to_string(),
                raw_key,
                codemirror_key,
                has_desktop_conflict,
                conflict_reason,
                enabled: !has_desktop_conflict,
            });
        } else {
            let reason = if raw_cmd.starts_with("workbench.") {
                "VS Code workbench command (terminal/sidebar/debugger) is not applicable in notes editor"
            } else {
                "Unsupported or extension-specific command"
            };
            unmapped.push(UnmappedKeybinding {
                raw_key,
                vscode_command: raw_cmd,
                reason: reason.to_string(),
            });
        }
    }

    Ok(KeybindingsImportReport {
        mapped,
        unmapped,
        conflicts_count,
    })
}

fn map_vscode_command(cmd: &str) -> Option<&'static str> {
    match cmd {
        "editor.action.copyLinesDownAction" => Some("copyLineDown"),
        "editor.action.copyLinesUpAction" => Some("copyLineUp"),
        "editor.action.moveLinesDownAction" => Some("moveLineDown"),
        "editor.action.moveLinesUpAction" => Some("moveLineUp"),
        "editor.action.deleteLines" => Some("deleteLine"),
        "editor.action.insertLineAfter" => Some("insertBlankLine"),
        "editor.action.insertLineBefore" => Some("insertBlankLineAbove"),
        "editor.action.insertCursorAbove" => Some("addCursorAbove"),
        "editor.action.insertCursorBelow" => Some("addCursorBelow"),
        "editor.action.addSelectionToNextFindMatch" => Some("selectNextOccurrence"),
        "editor.action.selectHighlights" => Some("selectSelectionMatches"),
        "expandLineSelection" => Some("selectLine"),
        "editor.action.smartSelect.expand" => Some("selectParentSyntax"),
        "editor.action.indentLines" => Some("indentMore"),
        "editor.action.outdentLines" => Some("indentLess"),
        "deleteWordLeft" => Some("deleteGroupBackward"),
        "deleteWordRight" => Some("deleteGroupForward"),
        "editor.fold" => Some("foldCode"),
        "editor.unfold" => Some("unfoldCode"),
        "editor.action.commentLine" => Some("toggleComment"),
        "undo" => Some("undo"),
        "redo" => Some("redo"),
        _ => None,
    }
}

/// Converts a VS Code chord/key string (e.g. `ctrl+shift+k`, `alt+down`) to CodeMirror 6 key syntax.
pub fn to_codemirror_key(vscode_key: &str) -> String {
    vscode_key
        .split_whitespace()
        .map(|part| {
            part.split('+')
                .map(|tok| match tok.trim().to_lowercase().as_str() {
                    "ctrl" | "cmd" | "meta" => "Mod".to_string(),
                    "shift" => "Shift".to_string(),
                    "alt" => "Alt".to_string(),
                    "win" | "super" => "Meta".to_string(),
                    "up" => "ArrowUp".to_string(),
                    "down" => "ArrowDown".to_string(),
                    "left" => "ArrowLeft".to_string(),
                    "right" => "ArrowRight".to_string(),
                    "enter" => "Enter".to_string(),
                    "backspace" => "Backspace".to_string(),
                    "delete" => "Delete".to_string(),
                    "escape" | "esc" => "Escape".to_string(),
                    "space" => "Space".to_string(),
                    other => other.to_string(),
                })
                .collect::<Vec<_>>()
                .join("-")
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn detect_gnome_conflict(vscode_key: &str) -> Option<String> {
    let lower = vscode_key.to_lowercase();
    if lower.contains("win+") || lower.contains("super+") {
        return Some("Super/Win combinations are reserved by GNOME Shell".to_string());
    }
    if lower.contains("ctrl+alt+left")
        || lower.contains("ctrl+alt+right")
        || lower.contains("ctrl+alt+up")
        || lower.contains("ctrl+alt+down")
    {
        return Some("Ctrl+Alt+Arrows can conflict with GNOME workspace switching".to_string());
    }
    if lower == "alt+tab" || lower == "alt+f4" {
        return Some("Reserved by GNOME window switching/closing".to_string());
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_jsonc_with_comments_trailing_commas_and_reports_unmapped_and_conflicts() {
        let raw = r#"
        // My VS Code shortcuts
        [
            /* Copy line down override */
            {
                "key": "ctrl+alt+down",
                "command": "editor.action.copyLinesDownAction",
                "when": "editorTextFocus"
            },
            {
                "key": "ctrl+shift+d",
                "command": "editor.action.deleteLines", // inline comment
            },
            {
                "key": "ctrl+`",
                "command": "workbench.action.terminal.toggleTerminal"
            },
            {
                "key": "ctrl+alt+x",
                "command": "editor.action.insertLineAfter",
                "when": "comment // inside string must stay"
            },
        ]
        "#;

        let report = parse_vscode_keybindings(raw).unwrap();
        assert_eq!(report.mapped.len(), 3);
        assert_eq!(report.unmapped.len(), 1);
        assert_eq!(report.conflicts_count, 1);
        assert_eq!(report.mapped[0].editor_action, "copyLineDown");
        assert!(report.mapped[0].has_desktop_conflict);
        assert!(!report.mapped[0].enabled);
        assert_eq!(report.mapped[1].codemirror_key, "Mod-Shift-d");
        assert_eq!(
            report.unmapped[0].vscode_command,
            "workbench.action.terminal.toggleTerminal"
        );
    }
}
