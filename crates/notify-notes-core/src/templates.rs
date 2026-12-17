use std::path::Path;

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

/// Plain Markdown note template loaded from `<data_dir>/templates/*.md`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteTemplate {
    pub id: String,
    pub name: String,
    pub default_tags: Vec<String>,
    pub default_reminder_time: Option<String>,
    pub body_md: String,
}

/// Built-in default `.md` templates seeded on first run (Meeting, Daily, Bug).
pub fn default_template_files() -> &'static [(&'static str, &'static str)] {
    &[
        (
            "meeting.md",
            r#"---
name: Meeting
tags: meeting
---
# Meeting — {{date}}

**Attendees:** 

## Agenda
- 

## Notes


## Action Items
- [ ] 
"#,
        ),
        (
            "daily.md",
            r#"---
name: Daily
tags: daily
reminder: 09:00
---
# Daily Plan — {{date}}

## Top 3 Priorities
- [ ] 
- [ ] 
- [ ] 

## Schedule


## End-of-Day Review
- 
"#,
        ),
        (
            "bug.md",
            r#"---
name: Bug
tags: bug
---
# Bug Report — {{date}}

## Summary


## Steps to Reproduce
1. 

## Expected vs Actual
- **Expected:** 
- **Actual:** 

## Environment & Fix Notes
- 
"#,
        ),
    ]
}

/// Ensures default plain `.md` template files exist in `templates_dir` without overwriting user edits.
pub fn ensure_default_templates(templates_dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(templates_dir)?;
    for (filename, content) in default_template_files() {
        let path = templates_dir.join(filename);
        if !path.exists() {
            std::fs::write(path, content)?;
        }
    }
    Ok(())
}

/// Loads all `.md` templates from `templates_dir`, substituting `{{date}}` with `today`.
pub fn load_templates(templates_dir: &Path, today: NaiveDate) -> std::io::Result<Vec<NoteTemplate>> {
    ensure_default_templates(templates_dir)?;
    let mut templates = Vec::new();
    let date_str = today.format("%Y-%m-%d").to_string();

    for entry in std::fs::read_dir(templates_dir)? {
        let entry = entry?;
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let raw = std::fs::read_to_string(&path)?;
        templates.push(parse_template_markdown(stem, &raw, &date_str));
    }

    templates.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(templates)
}

pub fn parse_template_markdown(id: &str, raw: &str, date_str: &str) -> NoteTemplate {
    let mut name = capitalize_first(id);
    let mut default_tags = Vec::new();
    let mut default_reminder_time = None;
    let mut body = raw;

    if let Some(after_open) = raw.strip_prefix("---\n") {
        if let Some((frontmatter, rest)) = after_open.split_once("\n---\n") {
            body = rest;
            for line in frontmatter.lines() {
                if let Some((k, v)) = line.split_once(':') {
                    let key = k.trim();
                    let val = v.trim();
                    match key {
                        "name" if !val.is_empty() => name = val.to_string(),
                        "tags" => {
                            default_tags = val
                                .split(',')
                                .map(|t| t.trim().trim_start_matches('#').to_lowercase())
                                .filter(|t| !t.is_empty())
                                .collect();
                        }
                        "reminder" if !val.is_empty() => {
                            default_reminder_time = Some(val.to_string());
                        }
                        _ => {}
                    }
                }
            }
        }
    }

    NoteTemplate {
        id: id.to_string(),
        name,
        default_tags,
        default_reminder_time,
        body_md: body.replace("{{date}}", date_str),
    }
}

fn capitalize_first(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_daily_template_with_date_and_reminder() {
        let dir = std::env::temp_dir().join(format!("nn-tmpl-{}", uuid::Uuid::new_v4()));
        let today = NaiveDate::from_ymd_opt(2026, 12, 17).unwrap();
        let list = load_templates(&dir, today).unwrap();
        assert_eq!(list.len(), 3);
        let daily = list.iter().find(|t| t.id == "daily").unwrap();
        assert_eq!(daily.default_tags, vec!["daily"]);
        assert_eq!(daily.default_reminder_time.as_deref(), Some("09:00"));
        assert!(daily.body_md.contains("2026-12-17"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

