use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};

use chrono::{DateTime, Utc};
use tokio::io::unix::AsyncFd;

/// Result of waiting on the Linux kernel `timerfd`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TimerWake {
    /// Timer expired normally.
    Expired,
    /// System clock jumped (NTP, timezone change, manual set, or resume) via `TFD_TIMER_CANCEL_ON_SET`.
    ClockChanged,
}

/// Event-driven wrapper around Linux `timerfd` (`CLOCK_REALTIME` + `TFD_TIMER_CANCEL_ON_SET`).
/// Sleeps in the kernel with zero polling until the next reminder or a system clock jump.
pub struct KernelTimerFd {
    async_fd: AsyncFd<OwnedFd>,
}

impl KernelTimerFd {
    pub fn new() -> io::Result<Self> {
        let fd = unsafe {
            libc::timerfd_create(
                libc::CLOCK_REALTIME,
                libc::TFD_NONBLOCK | libc::TFD_CLOEXEC,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        let owned = unsafe { OwnedFd::from_raw_fd(fd) };
        // SAFETY: `owned` is an exclusively owned `OwnedFd` for the lifetime of `AsyncFd`.
        let async_fd = unsafe {
            AsyncFd::register_with_interest(owned, tokio::io::Interest::READABLE)
                .map_err(|err| err.into_parts().1)?
        };
        Ok(Self { async_fd })
    }

    /// Arms the timer to wake at `target_utc`, or disarms it if `None`.
    pub fn arm(&self, target_utc: Option<DateTime<Utc>>) -> io::Result<()> {
        let spec = match target_utc {
            None => libc::itimerspec {
                it_interval: libc::timespec {
                    tv_sec: 0,
                    tv_nsec: 0,
                },
                it_value: libc::timespec {
                    tv_sec: 0,
                    tv_nsec: 0,
                },
            },
            Some(ts) => {
                // Ensure tv_sec >= 1 so it_value is never treated as "disarm".
                let secs = ts.timestamp().max(1);
                let nsecs = i64::from(ts.timestamp_subsec_nanos()).clamp(0, 999_999_999);
                libc::itimerspec {
                    it_interval: libc::timespec {
                        tv_sec: 0,
                        tv_nsec: 0,
                    },
                    it_value: libc::timespec {
                        tv_sec: secs,
                        tv_nsec: nsecs,
                    },
                }
            }
        };

        let flags = if target_utc.is_some() {
            libc::TFD_TIMER_ABSTIME | libc::TFD_TIMER_CANCEL_ON_SET
        } else {
            0
        };

        let rc = unsafe {
            libc::timerfd_settime(
                self.async_fd.as_raw_fd(),
                flags,
                &spec as *const libc::itimerspec,
                std::ptr::null_mut(),
            )
        };
        if rc < 0 {
            let err = io::Error::last_os_error();
            // ECANCELED can occur immediately if clock changed right before arming.
            if err.raw_os_error() == Some(libc::ECANCELED) {
                return Ok(());
            }
            return Err(err);
        }
        Ok(())
    }

    /// Suspends asynchronously until either the timer expires or the system clock jumps.
    pub async fn wait(&self) -> io::Result<TimerWake> {
        loop {
            let mut guard = self.async_fd.readable().await?;
            match drain_timerfd(guard.get_inner().as_raw_fd()) {
                Ok(Some(wake)) => {
                    guard.clear_ready();
                    return Ok(wake);
                }
                Ok(None) => {
                    guard.clear_ready();
                }
                Err(err) => {
                    guard.clear_ready();
                    return Err(err);
                }
            }
        }
    }
}

fn drain_timerfd(fd: RawFd) -> io::Result<Option<TimerWake>> {
    let mut expirations: u64 = 0;
    let n = unsafe {
        libc::read(
            fd,
            (&mut expirations as *mut u64).cast::<libc::c_void>(),
            std::mem::size_of::<u64>(),
        )
    };
    if n >= 0 {
        return Ok(Some(TimerWake::Expired));
    }

    let err = io::Error::last_os_error();
    match err.raw_os_error() {
        Some(code) if code == libc::EAGAIN || code == libc::EWOULDBLOCK => Ok(None),
        Some(code) if code == libc::ECANCELED => Ok(Some(TimerWake::ClockChanged)),
        _ => Err(err),
    }
}

