// P2-08: IncomingHandler validation methods — nonce, timestamp, rate limit checks

use std::time::Instant;

use super::types::*;
use super::IncomingHandler;

impl IncomingHandler {
    pub(crate) fn validate_nonce(&mut self, nonce: &str) -> Result<(), RejectReason> {
        if self.nonce_cache.contains(nonce) {
            return Err(RejectReason::NonceReplay {
                nonce: nonce.to_string(),
            });
        }

        // Add to cache with FIFO eviction
        if self.nonce_cache.len() >= MAX_NONCE_CACHE {
            if let Some(oldest) = self.nonce_order.pop_front() {
                self.nonce_cache.remove(&oldest);
            }
        }
        self.nonce_cache.insert(nonce.to_string());
        self.nonce_order.push_back(nonce.to_string());

        Ok(())
    }

    pub(crate) fn validate_timestamp(&self, timestamp: u64) -> Result<(), RejectReason> {
        let now = Self::now_millis();

        if timestamp > now {
            let ahead_ms = timestamp - now;
            let ahead_secs = ahead_ms / 1000;
            if ahead_secs > TIMESTAMP_FUTURE_TOLERANCE_SECS {
                return Err(RejectReason::TimestampFuture { ahead_secs });
            }
        } else {
            let age_ms = now - timestamp;
            let age_secs = age_ms / 1000;
            if age_secs > TIMESTAMP_WINDOW_SECS {
                return Err(RejectReason::TimestampExpired {
                    age_secs,
                    max_secs: TIMESTAMP_WINDOW_SECS,
                });
            }
        }

        Ok(())
    }

    pub(crate) fn validate_request_id(&self, request_id: &str) -> Result<(), RejectReason> {
        if !self.pending_requests.contains(request_id) {
            return Err(RejectReason::UnknownRequestId {
                request_id: request_id.to_string(),
            });
        }
        Ok(())
    }

    pub(crate) fn check_rate_limit(&self, device_id: &str) -> Result<(), RejectReason> {
        if let Some(&(count, window_start)) = self.rate_counters.get(device_id) {
            let elapsed = window_start.elapsed();
            if elapsed.as_secs() < RATE_LIMIT_WINDOW_SECS {
                if count >= RATE_LIMIT_MAX {
                    return Err(RejectReason::RateLimited {
                        device_id: device_id.to_string(),
                        count: count + 1,
                        window_secs: RATE_LIMIT_WINDOW_SECS,
                    });
                }
            }
            // Window expired -- will be reset by increment_rate_counter
        }
        Ok(())
    }

    pub(crate) fn increment_rate_counter(&mut self, device_id: &str) {
        let entry = self.rate_counters.get(device_id);
        match entry {
            Some(&(count, window_start)) => {
                if window_start.elapsed().as_secs() >= RATE_LIMIT_WINDOW_SECS {
                    // Window expired -- reset
                    self.rate_counters.insert(device_id.to_string(), (1, Instant::now()));
                } else {
                    self.rate_counters.insert(device_id.to_string(), (count + 1, window_start));
                }
            }
            None => {
                self.rate_counters.insert(device_id.to_string(), (1, Instant::now()));
            }
        }
    }

    pub(crate) fn now_millis() -> u64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64
    }
}
