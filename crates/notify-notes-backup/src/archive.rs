use std::io::{Cursor, Read};
use std::path::Path;

use chrono::Utc;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use notify_notes_core::{BackupBundle, ChecklistProgress, Item, ItemStatus};
use tar::{Archive, Builder, Header};
use uuid::Uuid;

use crate::error::BackupError;

const MAX_MANIFEST_BYTES: u64 = 64 * 1024 * 1024;

/// Builds a compressed `.tar.gz` open backup archive containing `manifest.json`
/// plus plain `.md` files with YAML frontmatter under `notes/` and `trash/`.
pub fn build_open_archive_bytes(bundle: &BackupBundle) -> Result<Vec<u8>, BackupError> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    {
        let mut tar = Builder::new(&mut encoder);

        let manifest_bytes = serde_json::to_vec_pretty(bundle)?;
        append_tar_bytes(&mut tar, "manifest.json", &manifest_bytes)?;

        for item in &bundle.items {
            let folder = if item.deleted_at_utc.is_some() {
                "trash"
            } else {
                "notes"
            };
            let short_id = &item.id.to_string()[..8];
            let slug = slugify(&item.title);
            let filename = format!("{folder}/{slug}-{short_id}.md");
            let md = render_item_markdown_file(item);
            append_tar_bytes(&mut tar, &filename, md.as_bytes())?;
        }

        tar.finish()?;
    }

    Ok(encoder.finish()?)
}

/// Extracts and validates `manifest.json` from a `.tar.gz` backup archive.
pub fn parse_open_archive_bytes(tgz_bytes: &[u8]) -> Result<BackupBundle, BackupError> {
    let decoder = GzDecoder::new(Cursor::new(tgz_bytes));
    let mut archive = Archive::new(decoder);

    for entry in archive.entries()? {
        let entry = entry?;
        let path = entry.path()?;
        if path == Path::new("manifest.json") {
            let size = entry.header().size()?;
            if size > MAX_MANIFEST_BYTES {
                return Err(BackupError::InvalidArchive(
                    "manifest.json exceeds safety limit".to_string(),
                ));
            }
            let mut buf = Vec::with_capacity(size as usize);
            entry.take(MAX_MANIFEST_BYTES + 1).read_to_end(&mut buf)?;
            let bundle: BackupBundle = serde_json::from_slice(&buf)?;
            return Ok(bundle);
        }
    }

    Err(BackupError::InvalidArchive(
        "archive is missing manifest.json".to_string(),
    ))
}

/// Exports the full `BackupBundle` to a human-browseable directory (`manifest.json` + `.md` files).
pub fn export_to_folder(bundle: &BackupBundle, dest_dir: &Path) -> Result<usize, BackupError> {
    std::fs::create_dir_all(dest_dir.join("notes"))?;
    std::fs::create_dir_all(dest_dir.join("trash"))?;

    let manifest_bytes = serde_json::to_vec_pretty(bundle)?;
    std::fs::write(dest_dir.join("manifest.json"), manifest_bytes)?;

    for item in &bundle.items {
        let folder = if item.deleted_at_utc.is_some() {
            "trash"
        } else {
            "notes"
        };
        let short_id = &item.id.to_string()[..8];
        let slug = slugify(&item.title);
        let path = dest_dir.join(folder).join(format!("{slug}-{short_id}.md"));
        std::fs::write(path, render_item_markdown_file(item))?;
    }

    Ok(bundle.items.len())
}

/// Imports from a Notify Notes export directory (`manifest.json`) or falls back to scanning `.md` files.
pub fn import_from_folder(src_dir: &Path) -> Result<BackupBundle, BackupError> {
    let manifest_path = src_dir.join("manifest.json");
    if manifest_path.exists() {
        let raw = std::fs::read(&manifest_path)?;
        let bundle: BackupBundle = serde_json::from_slice(&raw)?;
        return Ok(bundle);
    }

    // Fallback: import plain Markdown folder (e.g., Obsidian / Markdown export).
    let mut items = Vec::new();
    collect_markdown_items(src_dir, &mut items)?;
    if items.is_empty() {
        return Err(BackupError::InvalidArchive(format!(
            "no manifest.json or .md files found in {}",
            src_dir.display()
        )));
    }

    Ok(BackupBundle {
        version: 2,
        exported_at_utc: Utc::now(),
        items,
        reminders: Vec::new(),
        events: Vec::new(),
        drawings: Vec::new(),
        drawing_blobs: Vec::new(),
    })
}

fn collect_markdown_items(dir: &Path, out: &mut Vec<Item>) -> Result<(), BackupError> {
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if path.is_dir() {
            collect_markdown_items(&path, out)?;
        } else if path.extension().and_then(|e| e.to_str()) == Some("md") {
            let content = std::fs::read_to_string(&path)?;
            let stem = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("Imported Note");
            let now = Utc::now();
            out.push(Item {
                id: Uuid::new_v4(),
                title: stem.to_string(),
                content_md: content,
                status: ItemStatus::Note,
                is_pinned: false,
                tags: Vec::new(),
                due_at_utc: None,
                checklist: ChecklistProgress::default(),
                created_at_utc: now,
                updated_at_utc: now,
                completed_at_utc: None,
                deleted_at_utc: None,
            });
        }
    }
    Ok(())
}

fn append_tar_bytes<W: std::io::Write>(
    tar: &mut Builder<W>,
    path: &str,
    data: &[u8],
) -> Result<(), BackupError> {
    let mut header = Header::new_gnu();
    header.set_size(data.len() as u64);
    header.set_mode(0o644);
    header.set_cksum();
    tar.append_data(&mut header, path, data)?;
    Ok(())
}

fn render_item_markdown_file(item: &Item) -> String {
    let tags = item.tags.join(", ");
    let due = item
        .due_at_utc
        .map(|d| d.to_rfc3339())
        .unwrap_or_default();
    format!(
        "---\nid: {}\ntitle: {}\nstatus: {}\npinned: {}\ntags: [{}]\ndue_at_utc: {}\nupdated_at_utc: {}\n---\n\n{}",
        item.id,
        item.title.replace('\n', " "),
        item.status.as_str(),
        item.is_pinned,
        tags,
        due,
        item.updated_at_utc.to_rfc3339(),
        item.content_md
    )
}

fn slugify(title: &str) -> String {
    let slug: String = title
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    if slug.is_empty() {
        "note".to_string()
    } else {
        slug.chars().take(40).collect()
    }
}
