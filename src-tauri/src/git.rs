use crate::{cli::redact, project::ProjectError};
use std::{ffi::OsStr, path::{Path, PathBuf}, process::{Command, Output, Stdio}};

fn execute(root: &Path, args: impl IntoIterator<Item = impl AsRef<OsStr>>) -> Result<Output, ProjectError> {
    let mut command = Command::new("git");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    Ok(command.arg("-C").arg(root).args(["-c", "core.hooksPath=/dev/null", "-c", "core.quotePath=false"])
        .args(args).env("GIT_TERMINAL_PROMPT", "0").stdin(Stdio::null()).output()?)
}

pub fn git(root: &Path, args: impl IntoIterator<Item = impl AsRef<OsStr>>) -> Result<String, ProjectError> {
    let output = execute(root, args)?;
    if output.status.success() { return Ok(String::from_utf8_lossy(&output.stdout).into_owned()); }
    Err(ProjectError::message(redact(String::from_utf8_lossy(&output.stderr).trim())))
}

#[derive(Clone)]
pub struct Worktree {
    pub checkout: PathBuf,
    pub cwd: PathBuf,
    pub base: String,
    pub branch: String,
}

pub fn root(project: &Path) -> Result<PathBuf, ProjectError> {
    Ok(dunce::canonicalize(PathBuf::from(git(project, ["rev-parse", "--show-toplevel"])?.trim()))?)
}

pub fn create(project: &Path, destination: PathBuf, branch: String) -> Result<Worktree, ProjectError> {
    let root = root(project)?;
    let project = dunce::canonicalize(project)?;
    let relative = project.strip_prefix(&root).map_err(|_| ProjectError::message("项目目录不在 Git 工作区内"))?;
    let base = git(&root, ["rev-parse", "--verify", "HEAD"])?.trim().to_owned();
    std::fs::create_dir_all(destination.parent().expect("worktree must have a parent"))?;
    git(&root, [OsStr::new("worktree"), OsStr::new("add"), OsStr::new("-b"), OsStr::new(&branch), destination.as_os_str(), OsStr::new(&base)])?;
    let cwd = destination.join(relative);
    if !cwd.is_dir() {
        return Err(ProjectError::message("项目子目录在当前 Git 提交中不存在"));
    }
    Ok(Worktree { checkout: destination, cwd, base, branch })
}

pub fn changes(root: &Path) -> Result<Vec<(String, bool)>, ProjectError> {
    let tracked = git(root, ["diff", "--name-only", "--no-renames", "-z", "HEAD"])?;
    let untracked = git(root, ["ls-files", "--others", "-z"])?;
    let mut paths = tracked.split_terminator('\0').map(|path| (path.to_owned(), true)).collect::<Vec<_>>();
    paths.extend(untracked.split_terminator('\0').map(|path| (path.to_owned(), false)));
    Ok(paths)
}

pub fn patch(root: &Path, path: &str, tracked: bool) -> Result<String, ProjectError> {
    if tracked {
        git(root, ["diff", "--no-ext-diff", "HEAD", "--", path])
    } else {
        let output = execute(root, ["diff", "--no-ext-diff", "--no-index", "--", "/dev/null", path])?;
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }
}

pub fn commit(tree: &Worktree, message: &str) -> Result<(), ProjectError> {
    let actual = git(&tree.checkout, ["branch", "--show-current"])?;
    if actual.trim() != tree.branch {
        return Err(ProjectError::message("CLI 更改了工作树分支，已停止记录改动"));
    }
    git(&tree.checkout, ["add", "-A"])?;
    if !git(&tree.checkout, ["diff", "--cached", "--name-only"])?.trim().is_empty() {
        git(&tree.checkout, ["-c", "user.name=Baton", "-c", "user.email=baton@local.invalid",
            "-c", "commit.gpgsign=false", "commit", "-m", message])?;
    }
    Ok(())
}

pub fn head(tree: &Worktree) -> Result<String, ProjectError> {
    Ok(git(&tree.checkout, ["rev-parse", "HEAD"])?.trim().to_owned())
}

pub fn refresh(tree: &Worktree, main: &Worktree) -> Result<Worktree, ProjectError> {
    let base = head(main)?;
    if tree.checkout != main.checkout {
        let branch = git(&tree.checkout, ["branch", "--show-current"])?;
        if branch.trim() != tree.branch { return Err(ProjectError::message("成员工作树已切换分支")); }
        git(&tree.checkout, ["reset", "--hard", &base])?;
    }
    Ok(Worktree { base, ..tree.clone() })
}

pub fn integrate(main: &Worktree, agent: &Worktree) -> Result<(), ProjectError> {
    if main.checkout == agent.checkout { return Ok(()); }
    let commit = head(agent)?;
    if commit == agent.base { return Ok(()); }
    match git(&main.checkout, ["-c", "user.name=Baton", "-c", "user.email=baton@local.invalid",
        "-c", "commit.gpgsign=false", "cherry-pick", &commit])
    {
        Ok(_) => Ok(()),
        Err(error) => {
            let _ = git(&main.checkout, ["cherry-pick", "--abort"]);
            Err(error)
        }
    }
}

pub fn current_branch(project: &Path) -> Result<String, ProjectError> {
    let value = git(project, ["symbolic-ref", "--short", "HEAD"])?;
    Ok(value.trim().into())
}

pub fn merge(project: &Path, target: &str, branch: &str) -> Result<(), ProjectError> {
    if current_branch(project)? != target { return Err(ProjectError::message(format!("请在项目工作区切回 {target} 后合并"))); }
    if !git(project, ["status", "--porcelain", "--untracked-files=no"])?.trim().is_empty() {
        return Err(ProjectError::message("项目有未提交的已跟踪改动，请先处理后再合并"));
    }
    git(project, ["merge", "--ff-only", branch])?;
    Ok(())
}
