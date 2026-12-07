use crate::{cli::redact, git::{self, Worktree}, project::{Member, ProjectError}};
use globset::{GlobBuilder, GlobSet, GlobSetBuilder};
use serde::Serialize;
use std::path::{Component, Path};

#[derive(Serialize)]
pub struct Violation {
    pub path: String,
    pub diff: String,
}

fn globs(patterns: &[String]) -> Result<GlobSet, ProjectError> {
    let mut set = GlobSetBuilder::new();
    for pattern in patterns {
        let glob = GlobBuilder::new(&pattern.replace('\\', "/")).literal_separator(true)
            .case_insensitive(cfg!(windows)).build()
            .map_err(|error| ProjectError::message(format!("路径范围格式无效：{error}")))?;
        set.add(glob);
    }
    set.build().map_err(|error| ProjectError::message(error.to_string()))
}

pub fn validate(member: &Member) -> Result<(), ProjectError> {
    globs(&member.scope)?;
    globs(&member.deny)?;
    Ok(())
}

pub fn enforce(tree: &Worktree, member: &Member) -> Result<(Vec<Violation>, String), ProjectError> {
    let allow = globs(&member.scope)?;
    let deny = globs(&member.deny)?;
    let project = tree.cwd.strip_prefix(&tree.checkout).expect("worktree project must be inside checkout");
    let branch = git::git(&tree.checkout, ["branch", "--show-current"])?;
    if branch.trim() != tree.branch { return Err(ProjectError::message("CLI 更改了工作树分支")); }
    let head = git::git(&tree.checkout, ["rev-parse", "HEAD"])?;
    if head.trim() != tree.base {
        return Err(ProjectError::message("CLI 自行提交了改动，请核对任务分支"));
    }
    let mut violations = Vec::new();
    let mut patch = String::new();
    for (name, tracked) in git::changes(&tree.checkout)? {
        let path = Path::new(&name);
        if path.components().any(|component| !matches!(component, Component::Normal(_))) {
            return Err(ProjectError::message("Git 返回了无法处理的路径"));
        }
        let relative = path.strip_prefix(project).ok().map(|p| p.to_string_lossy().replace('\\', "/"));
        let permitted = relative.as_ref().is_some_and(|relative| {
            !relative.eq_ignore_ascii_case(".baton") && !relative.to_ascii_lowercase().starts_with(".baton/")
             && !deny.is_match(relative)
             && (member.perm == "full" || member.perm == "ws" && allow.is_match(relative))
        });
        let diff = redact(&git::patch(&tree.checkout, &name, tracked)?);
        if permitted {
            patch.push_str(&diff);
            continue;
        }
        if tracked {
            git::git(&tree.checkout, ["restore", "--source=HEAD", "--staged", "--worktree", "--", &name])?;
        } else {
            let file = tree.checkout.join(path);
            let parent = file.parent().unwrap().canonicalize()?;
            if !parent.starts_with(tree.checkout.canonicalize()?) {
                return Err(ProjectError::message("越界文件通过链接指向工作树外"));
            }
            std::fs::remove_file(file)?;
        }
        violations.push(Violation { path: name, diff });
    }
    Ok((violations, patch))
}
