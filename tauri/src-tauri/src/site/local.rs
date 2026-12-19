//! Only enabled in the separate, on-site build. This is a deployment guard
//! against a wrong machine, process or listener. The report still authenticates
//! each user. A Python image name is not a cryptographic service identity.
use sha2::{Digest, Sha256};
use std::{mem::size_of, sync::OnceLock};
use windows_sys::Win32::{
    Foundation::{CloseHandle, ERROR_INSUFFICIENT_BUFFER, FILETIME},
    NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCPROW_OWNER_PID, TCP_TABLE_OWNER_PID_LISTENER,
    },
    Networking::WinSock::AF_INET,
    System::{
        SystemInformation::{ComputerNameNetBIOS, GetComputerNameExW},
        Threading::{
            GetProcessTimes, OpenProcess, QueryFullProcessImageNameW,
            PROCESS_QUERY_LIMITED_INFORMATION,
        },
    },
};

// A RemoteView display label may differ from the Windows NetBIOS name.
const DEVICE: &str = include_str!("../../../integrations/seohan-pc/onsite-device.sha256");
const NOT_HERE: &str = "등록된 서한 현장 PC에서만 로그인할 수 있습니다. Windows 장치 이름이 바뀌었다면 관리자에게 문의하세요.";
const NAME_ERROR: &str = "Windows 장치 이름을 확인할 수 없어 리포트 연결을 중단했습니다.";
const OTHER_PROCESS: &str = "이 PC에서 리포트 포트를 사용하는 프로그램을 확인할 수 없습니다. 기존 서한 리포트의 실행 상태를 확인하세요.";
const OFF: &str = "이 PC의 서한 리포트를 확인하세요. 127.0.0.1:8765에서 실행 중이어야 합니다.";
const CHANGED: &str = "리포트 프로세스가 바뀌었습니다. 기존 창을 닫고 다시 로그인하세요.";
static OWNER: OnceLock<(u32, u64)> = OnceLock::new();

fn select_pid(rows: &[MIB_TCPROW_OWNER_PID]) -> Option<u32> {
    let mut listeners = rows.iter().filter(|r| {
        u16::from_be(r.dwLocalPort as u16) == 8765
            && matches!(r.dwLocalAddr.to_ne_bytes(), [127, 0, 0, 1] | [0, 0, 0, 0])
    });
    let row = listeners.next()?;
    (listeners.next().is_none()
        && row.dwOwningPid != 0
        && row.dwLocalAddr.to_ne_bytes() == [127, 0, 0, 1])
    .then_some(row.dwOwningPid)
}

fn listener() -> Option<u32> {
    // Win32 returns a DWORD count followed by naturally DWORD-aligned rows.
    let mut words = vec![0u32; 2048];
    for _ in 0..3 {
        let mut bytes = (words.len() * size_of::<u32>()) as u32;
        // SAFETY: the buffer is writable for the full size passed and remains live.
        let status = unsafe {
            GetExtendedTcpTable(
                words.as_mut_ptr().cast(),
                &mut bytes,
                0,
                AF_INET as u32,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        if status == ERROR_INSUFFICIENT_BUFFER && (4..=4 * 1024 * 1024).contains(&bytes) {
            words.resize((bytes as usize).div_ceil(4), 0);
            continue;
        }
        if status != 0 || bytes < 4 || bytes as usize > words.len() * 4 {
            return None;
        }
        let count = words[0] as usize;
        if count > (bytes as usize - 4) / size_of::<MIB_TCPROW_OWNER_PID>() {
            return None;
        }
        // SAFETY: MIB_TCPROW_OWNER_PID contains only DWORDs. Its alignment is
        // that of u32 and count was checked against the initialized buffer.
        let rows = unsafe { std::slice::from_raw_parts(words[1..].as_ptr().cast(), count) };
        return select_pid(rows);
    }
    None
}

fn process(pid: u32) -> Option<u64> {
    let mut path = [0u16; 2048];
    let mut n = path.len() as u32;
    let mut times = [FILETIME::default(); 4];
    // SAFETY: we hold the process handle until the final query returns, and
    // request query-only access. Output DWORDs and path storage remain live.
    let ok = unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return None;
        }
        let ok = QueryFullProcessImageNameW(h, 0, path.as_mut_ptr(), &mut n) != 0
            && GetProcessTimes(
                h,
                &mut times[0],
                &mut times[1],
                &mut times[2],
                &mut times[3],
            ) != 0;
        CloseHandle(h);
        ok
    };
    if !ok {
        return None;
    }
    let file = String::from_utf16(path.get(..n as usize)?).ok()?;
    match file.rsplit('\\').next()?.to_ascii_lowercase().as_str() {
        "python.exe" | "pythonw.exe" => {
            Some((u64::from(times[0].dwHighDateTime) << 32) | u64::from(times[0].dwLowDateTime))
        }
        _ => None,
    }
}

fn device_matches(name: &str, expected: &str) -> bool {
    !name.is_empty()
        && name.is_ascii()
        && name.len() <= 15
        && hex::encode(Sha256::digest(name.to_ascii_uppercase().as_bytes())) == expected.trim()
}

pub(crate) fn ensure_listener() -> Result<(), &'static str> {
    let mut name = [0u16; 64];
    let mut n = name.len() as u32;
    // SAFETY: name and n refer to stack storage of the advertised sizes.
    if unsafe { GetComputerNameExW(ComputerNameNetBIOS, name.as_mut_ptr(), &mut n) } == 0 {
        return Err(NAME_ERROR);
    }
    let name =
        String::from_utf16(name.get(..n as usize).ok_or(NAME_ERROR)?).map_err(|_| NAME_ERROR)?;
    if !device_matches(&name, DEVICE) {
        return Err(NOT_HERE);
    }
    let pid = listener().ok_or(OFF)?;
    let owner = (pid, process(pid).ok_or(OTHER_PROCESS)?);
    if *OWNER.get_or_init(|| owner) != owner {
        return Err(CHANGED);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn match_only_the_enrolled_windows_name_not_the_remote_view_label() {
        assert_eq!(hex::decode(DEVICE.trim()).unwrap().len(), 32);
        assert!(!device_matches("DEMO-VIEW", DEVICE));
        let enrolled = hex::encode(Sha256::digest(b"DESKTOP-QATEST1"));
        assert!(device_matches("Desktop-QaTest1", &enrolled));
        assert!(device_matches(
            "DESKTOP-QATEST1",
            &format!("{enrolled}\r\n")
        ));
        for other in [
            "",
            "DEMO-VIEW",
            "DESKTOP-QATEST2",
            "DESKTOP-QATEST1.",
            "DESKTOP-QATEST1\0",
        ] {
            assert!(!device_matches(other, &enrolled));
        }
        assert!(!device_matches("DESKTOP-QATEST1", ""));
    }

    #[test]
    fn only_one_loopback_report_listener_is_eligible() {
        let row = MIB_TCPROW_OWNER_PID {
            dwLocalAddr: u32::from_ne_bytes([127, 0, 0, 1]),
            dwLocalPort: u32::from(8765u16.to_be()),
            dwOwningPid: 47,
            ..Default::default()
        };
        let all = MIB_TCPROW_OWNER_PID {
            dwLocalAddr: 0,
            ..row
        };
        assert_eq!(select_pid(&[row]), Some(47));
        assert_eq!(select_pid(&[all]), None);
        assert_eq!(select_pid(&[row, all]), None);
        assert_eq!(select_pid(&[row, row]), None);
        assert_eq!(
            select_pid(&[MIB_TCPROW_OWNER_PID {
                dwLocalPort: 0,
                ..row
            }]),
            None
        );
        assert_eq!(
            select_pid(&[MIB_TCPROW_OWNER_PID {
                dwLocalAddr: u32::from_ne_bytes([127, 0, 0, 2]),
                ..row
            }]),
            None
        );
    }
}
