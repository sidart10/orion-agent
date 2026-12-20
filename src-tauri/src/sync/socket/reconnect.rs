//! Exponential backoff with jitter for Socket.IO reconnection.

use std::time::Duration;

/// Configuration for reconnection backoff.
#[derive(Debug, Clone)]
pub struct ReconnectStrategy {
    /// Initial delay before first reconnection attempt.
    pub initial_delay: Duration,
    /// Maximum delay cap.
    pub max_delay: Duration,
    /// Multiplicative factor per attempt.
    pub factor: f64,
    /// Jitter factor (0.0 = none, 0.5 = ±50%).
    pub jitter: f64,
    /// Maximum number of attempts before giving up (None = infinite).
    pub max_attempts: Option<u32>,
}

impl Default for ReconnectStrategy {
    fn default() -> Self {
        Self {
            initial_delay: Duration::from_secs(1),
            max_delay: Duration::from_secs(30),
            factor: 2.0,
            jitter: 0.5,
            max_attempts: None,
        }
    }
}

impl ReconnectStrategy {
    /// Calculate the delay for a given attempt number (0-based).
    ///
    /// Formula: `min(initial * factor^attempt, max) * (1.0 - jitter + rand * 2 * jitter)`
    pub fn delay(&self, attempt: u32) -> Duration {
        let base = self.initial_delay.as_secs_f64() * self.factor.powi(attempt as i32);
        let capped = base.min(self.max_delay.as_secs_f64());

        let jittered = if self.jitter > 0.0 {
            let random: f64 = rand::random();
            capped * (1.0 - self.jitter + random * 2.0 * self.jitter)
        } else {
            capped
        };

        Duration::from_secs_f64(jittered.max(0.01)) // floor at 10ms
    }

    /// Whether we should keep trying at this attempt count.
    pub fn should_retry(&self, attempt: u32) -> bool {
        match self.max_attempts {
            Some(max) => attempt < max,
            None => true,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_values() {
        let s = ReconnectStrategy::default();
        assert_eq!(s.initial_delay, Duration::from_secs(1));
        assert_eq!(s.max_delay, Duration::from_secs(30));
        assert_eq!(s.factor, 2.0);
        assert_eq!(s.jitter, 0.5);
        assert!(s.max_attempts.is_none());
    }

    #[test]
    fn exponential_growth_without_jitter() {
        let s = ReconnectStrategy {
            jitter: 0.0,
            ..Default::default()
        };
        assert_eq!(s.delay(0), Duration::from_secs(1)); // 1 * 2^0 = 1
        assert_eq!(s.delay(1), Duration::from_secs(2)); // 1 * 2^1 = 2
        assert_eq!(s.delay(2), Duration::from_secs(4)); // 1 * 2^2 = 4
        assert_eq!(s.delay(3), Duration::from_secs(8)); // 1 * 2^3 = 8
        assert_eq!(s.delay(4), Duration::from_secs(16)); // 1 * 2^4 = 16
    }

    #[test]
    fn caps_at_max_delay() {
        let s = ReconnectStrategy {
            jitter: 0.0,
            max_delay: Duration::from_secs(10),
            ..Default::default()
        };
        assert_eq!(s.delay(5), Duration::from_secs(10)); // 1 * 2^5 = 32, capped at 10
        assert_eq!(s.delay(10), Duration::from_secs(10));
    }

    #[test]
    fn jitter_stays_in_range() {
        let s = ReconnectStrategy::default();
        // With 0.5 jitter, delay(0) base is 1s, range should be [0.5, 1.5]
        for _ in 0..100 {
            let d = s.delay(0);
            assert!(d >= Duration::from_millis(500), "too low: {:?}", d);
            assert!(d <= Duration::from_millis(1500), "too high: {:?}", d);
        }
    }

    #[test]
    fn should_retry_unlimited() {
        let s = ReconnectStrategy::default();
        assert!(s.should_retry(0));
        assert!(s.should_retry(100));
        assert!(s.should_retry(u32::MAX));
    }

    #[test]
    fn should_retry_with_limit() {
        let s = ReconnectStrategy {
            max_attempts: Some(5),
            ..Default::default()
        };
        assert!(s.should_retry(0));
        assert!(s.should_retry(4));
        assert!(!s.should_retry(5));
        assert!(!s.should_retry(6));
    }
}
