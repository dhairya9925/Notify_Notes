use crate::models::ChecklistProgress;

/// Counts Markdown task list checkboxes (`- [ ]`, `* [ ]`, `- [x]`, `- [X]`),
/// ignoring lines inside fenced code blocks (``` or ~~~).
pub fn count_checklist(markdown: &str) -> ChecklistProgress {
    let mut done = 0u32;
    let mut total = 0u32;
    let mut in_fence = false;
    let mut fence_char = '\0';

    for line in markdown.lines() {
        let trimmed = line.trim_start();
        if let Some(ch) = fence_marker(trimmed) {
            if !in_fence {
                in_fence = true;
                fence_char = ch;
            } else if fence_char == ch {
                in_fence = false;
                fence_char = '\0';
            }
            continue;
        }
        if in_fence {
            continue;
        }

        if let Some(checked) = parse_checkbox_line(trimmed) {
            total += 1;
            if checked {
                done += 1;
            }
        }
    }

    ChecklistProgress { done, total }
}

fn fence_marker(trimmed: &str) -> Option<char> {
    if trimmed.starts_with("```") {
        Some('`')
    } else if trimmed.starts_with("~~~") {
        Some('~')
    } else {
        None
    }
}

fn parse_checkbox_line(trimmed: &str) -> Option<bool> {
    let rest = trimmed
        .strip_prefix("- ")
        .or_else(|| trimmed.strip_prefix("* "))
        .or_else(|| trimmed.strip_prefix("+ "))?;
    let rest = rest.trim_start();
    if rest.starts_with("[ ]") && is_end_or_space(&rest[3..]) {
        Some(false)
    } else if (rest.starts_with("[x]") || rest.starts_with("[X]")) && is_end_or_space(&rest[3..]) {
        Some(true)
    } else {
        None
    }
}

fn is_end_or_space(s: &str) -> bool {
    s.is_empty() || s.starts_with(char::is_whitespace)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_checkboxes_outside_code_fences() {
        let md = r#"
# Project Tasks
- [x] Setup repo
- [ ] Write daemon
  * [X] Add tests
```markdown
- [ ] Not a real task
```
- [ ] Finalize docs
"#;
        assert_eq!(count_checklist(md), ChecklistProgress { done: 2, total: 4 });
    }
}

