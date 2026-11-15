use std::path::{Path, PathBuf};
use std::process::Command;

use anyhow::{Context, bail};

use crate::bridge::state_dir;

fn git(dir: &Path, args: &[&str]) -> anyhow::Result<String> {
    let out = Command::new("git").arg("-C").arg(dir).args(args).output().context("Can't run git")?;
    if !out.status.success() {
        bail!("{}", String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

pub fn current_branch(dir: &Path) -> Option<String> {
    git(dir, &["branch", "--show-current"]).ok().filter(|b| !b.is_empty())
}

/// Creates ~/.yagura/worktrees/<repo>/<name> on branch yagura/<name>.
pub fn create(dir: &Path, name: &str) -> anyhow::Result<(PathBuf, String)> {
    let root = PathBuf::from(git(dir, &["rev-parse", "--show-toplevel"]).context("Not a git repository")?);
    let repo = root.file_name().and_then(|s| s.to_str()).unwrap_or("repo");
    let path = state_dir().join("worktrees").join(repo).join(name);
    if path.exists() {
        bail!("Already exists: {}", path.display());
    }
    let branch = format!("yagura/{name}");
    let path_str = path.to_string_lossy().to_string();
    let exists = git(&root, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]).is_ok();
    if exists {
        git(&root, &["worktree", "add", &path_str, &branch])?;
    } else {
        git(&root, &["worktree", "add", "-b", &branch, &path_str])?;
    }
    Ok((path, branch))
}

/// ASCII slug for ids and branch names; None when nothing usable remains.
pub fn slugify(name: &str) -> Option<String> {
    let mut out = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let out = out.trim_end_matches('-').to_string();
    (!out.is_empty()).then_some(out)
}
