use std::sync::{Arc, RwLock};

use chrono::{DateTime, Duration, Utc};

/// Abstract wall-clock source so scheduler logic can be verified deterministically.
pub trait Clock: Send + Sync {
    fn now_utc(&self) -> DateTime<Utc>;
}

/// Real system UTC clock.
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_utc(&self) -> DateTime<Utc> {
        Utc::now()
    }
}

/// Deterministic simulated clock for testing forward/backward jumps, DST, and multi-day sleep.
#[derive(Debug, Clone)]
pub struct SimulatedClock {
    inner: Arc<RwLock<DateTime<Utc>>>,
}

impl SimulatedClock {
    pub fn new(initial: DateTime<Utc>) -> Self {
        Self {
            inner: Arc::new(RwLock::new(initial)),
        }
    }

    pub fn set(&self, target: DateTime<Utc>) {
        if let Ok(mut guard) = self.inner.write() {
            *guard = target;
        }
    }

    pub fn advance(&self, delta: Duration) -> DateTime<Utc> {
        if let Ok(mut guard) = self.inner.write() {
            *guard += delta;
            return *guard;
        }
        Utc::now()
    }
}

impl Clock for SimulatedClock {
    fn now_utc(&self) -> DateTime<Utc> {
        self.inner
            .read()
            .map(|guard| *guard)
            .unwrap_or_else(|e| *e.into_inner())
    }
}

