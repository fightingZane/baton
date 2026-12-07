use std::io;
use tokio::process::Child;

#[cfg(windows)]
pub struct ProcessTree(std::os::windows::io::OwnedHandle);

#[cfg(windows)]
impl ProcessTree {
    pub fn bind(child: &Child) -> io::Result<Self> {
        use std::os::windows::io::{AsRawHandle, FromRawHandle};
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
            SetInformationJobObject, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        };
        let pid_handle = child.raw_handle().ok_or_else(|| io::Error::other("子进程已结束"))?;
        let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if job.is_null() { return Err(io::Error::last_os_error()); }
        let handle = unsafe { std::os::windows::io::OwnedHandle::from_raw_handle(job) };
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if unsafe { SetInformationJobObject(handle.as_raw_handle(), JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(), std::mem::size_of_val(&limits) as u32) } == 0
        {
            return Err(io::Error::last_os_error());
        }
        if unsafe { AssignProcessToJobObject(handle.as_raw_handle(), pid_handle) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(handle))
    }

    pub fn terminate(&self) {
        use std::os::windows::io::AsRawHandle;
        unsafe { windows_sys::Win32::System::JobObjects::TerminateJobObject(self.0.as_raw_handle(), 1); }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::ProcessTree;
    use std::{os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle}, process::Stdio, time::Duration};
    use tokio::{io::{AsyncBufReadExt, AsyncWriteExt, BufReader}, process::Command, time::timeout};
    use windows_sys::Win32::{Foundation::WAIT_OBJECT_0, System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE}};

    #[tokio::test]
    async fn terminating_job_also_terminates_its_child_process() {
        let powershell = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let script = "$null=[Console]::ReadLine(); $p=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList '-NoProfile -Command Start-Sleep -Seconds 45' -WindowStyle Hidden -PassThru; Write-Output $p.Id; Start-Sleep -Seconds 45";
        let mut process = Command::new(powershell)
            .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script])
            .creation_flags(0x0800_0000).kill_on_drop(true).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        let tree = ProcessTree::bind(&process).unwrap();
        process.stdin.take().unwrap().write_all(b"go\n").await.unwrap();
        let child_pid: u32 = timeout(Duration::from_secs(8), BufReader::new(process.stdout.take().unwrap()).lines().next_line())
            .await.unwrap().unwrap().unwrap().trim().parse().unwrap();
        let child = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, child_pid) };
        assert!(!child.is_null());
        let child = unsafe { OwnedHandle::from_raw_handle(child) };
        tree.terminate();
        timeout(Duration::from_secs(5), process.wait()).await.unwrap().unwrap();
        assert_eq!(unsafe { WaitForSingleObject(child.as_raw_handle(), 5000) }, WAIT_OBJECT_0);
    }
}

#[cfg(not(windows))]
pub struct ProcessTree;

#[cfg(not(windows))]
impl ProcessTree {
    pub fn bind(_: &Child) -> io::Result<Self> { Ok(Self) }
    pub fn terminate(&self) {}
}
