//! Slowing down whoever is guessing passwords.

use std::collections::HashMap;
use std::hash::{BuildHasher, Hash, RandomState};
use std::net::IpAddr;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

/// How long failures count for, from the first of them.
const WINDOW: Duration = Duration::from_secs(15 * 60);
const PER_ADDRESS: u32 = 10;
/// Higher, as reaching it keeps the user out too. It's what stops a guesser with many addresses,
/// or one that makes them up because it can reach the server without going through the proxy.
const PER_USERNAME: u32 = 30;
/// Every attempt can bring a new address and username, so how many are kept has to have an end.
const MAX_KEPT: usize = 10_000;

struct Failures {
    count: u32,
    since: Instant,
}

/// Counts failed sign-ins. Only in memory, so a restart forgets them.
#[derive(Default)]
pub struct Limiter {
    hasher: RandomState,
    /// By a hash of the address or username, so that a huge username takes no more memory.
    failures: Mutex<HashMap<u64, Failures>>,
}

impl Limiter {
    /// Counts an attempt as a failure until [`Self::succeeded`] says otherwise, so that many at
    /// once can't all get in before the first has failed. Returns whether it's the last one
    /// allowed for now, or how long to wait if there have been too many.
    pub fn attempt(&self, address: IpAddr, username: &str, now: Instant) -> Result<bool, Duration> {
        let mut failures = self.failures.lock().unwrap_or_else(PoisonError::into_inner);
        failures.retain(|_, entry| now.duration_since(entry.since) < WINDOW);
        let keys = self.keys(address, username);
        let wait = keys
            .iter()
            .filter_map(|(key, limit)| failures.get(key).filter(|entry| entry.count >= *limit))
            .map(|entry| WINDOW - now.duration_since(entry.since))
            .max();
        if let Some(wait) = wait {
            return Err(wait);
        }

        let mut last = false;
        for (key, limit) in keys {
            if failures.len() >= MAX_KEPT && !failures.contains_key(&key) {
                // The fewest failures first, or a flood of new names would reset a real one's count.
                let least = failures
                    .iter()
                    .min_by_key(|(_, entry)| (entry.count, entry.since));
                let least = least.map(|(key, _)| *key);
                least.map(|key| failures.remove(&key));
            }
            let entry = failures.entry(key).or_insert(Failures { count: 0, since: now });
            entry.count += 1;
            last |= entry.count >= limit;
        }
        Ok(last)
    }

    /// Takes back the attempt, and forgets the username's failures. The address's earlier ones
    /// stay: someone with an account could otherwise guess at the others' between signing in.
    pub fn succeeded(&self, address: IpAddr, username: &str) {
        let mut failures = self.failures.lock().unwrap_or_else(PoisonError::into_inner);
        let [(address, _), (username, _)] = self.keys(address, username);
        failures.remove(&username);
        if let Some(entry) = failures.get_mut(&address) {
            entry.count -= 1;
            if entry.count == 0 {
                failures.remove(&address);
            }
        }
    }

    fn keys(&self, address: IpAddr, username: &str) -> [(u64, u32); 2] {
        [
            (self.key(("address", address)), PER_ADDRESS),
            // Usernames ignore case, so counting mustn't start over for each way to write one.
            (
                self.key(("username", username.to_ascii_lowercase())),
                PER_USERNAME,
            ),
        ]
    }

    fn key(&self, of: impl Hash) -> u64 {
        self.hasher.hash_one(of)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn address(last: u32) -> IpAddr {
        IpAddr::V4((0x0a00_0000 + last).into())
    }

    #[test]
    fn stops_an_address_that_keeps_failing() {
        let (limiter, start) = (Limiter::default(), Instant::now());
        for i in 1..=PER_ADDRESS {
            // Trying other usernames doesn't help.
            assert_eq!(
                limiter.attempt(address(1), &format!("user{i}"), start),
                Ok(i == PER_ADDRESS)
            );
        }
        assert_eq!(limiter.attempt(address(1), "bo", start), Err(WINDOW));
        assert_eq!(
            limiter.attempt(address(2), "bo", start),
            Ok(false),
            "others can still sign in"
        );
        assert!(limiter.attempt(address(1), "bo", start + WINDOW / 2).is_err());
        assert!(limiter.attempt(address(1), "bo", start + WINDOW).is_ok());
    }

    #[test]
    fn stops_guessing_from_many_addresses() {
        let (limiter, start) = (Limiter::default(), Instant::now());
        for i in 0..PER_USERNAME {
            let username = if i % 2 == 0 { "bo" } else { "BO" };
            assert!(limiter.attempt(address(i), username, start).is_ok());
        }
        assert!(limiter.attempt(address(999), "bo", start).is_err());
        assert!(limiter.attempt(address(999), "al", start).is_ok());
    }

    #[test]
    fn forgets_failures_after_a_success() {
        let (limiter, start) = (Limiter::default(), Instant::now());
        for _ in 0..5 * PER_USERNAME {
            assert!(limiter.attempt(address(1), "bo", start).is_ok());
            limiter.succeeded(address(1), "bo");
        }
    }

    #[test]
    fn signing_in_does_not_excuse_failures_for_others() {
        let (limiter, start) = (Limiter::default(), Instant::now());
        for i in 1..PER_ADDRESS {
            assert_eq!(limiter.attempt(address(1), &format!("user{i}"), start), Ok(false));
            assert!(limiter.attempt(address(1), "al", start).is_ok());
            limiter.succeeded(address(1), "al");
        }
        assert_eq!(limiter.attempt(address(1), "bo", start), Ok(true));
        assert!(limiter.attempt(address(1), "al", start).is_err());
    }

    #[test]
    fn keeps_count_through_a_flood() {
        let (limiter, start) = (Limiter::default(), Instant::now());
        for i in 0..PER_USERNAME {
            assert!(limiter.attempt(address(i), "bo", start).is_ok());
        }
        for i in 0..MAX_KEPT as u32 / 2 + 100 {
            assert!(
                limiter
                    .attempt(address(1000 + i), &format!("user{i}"), start)
                    .is_ok()
            );
        }
        assert!(limiter.attempt(address(999), "bo", start).is_err());
    }

    #[test]
    fn keeps_a_limited_number() {
        let (limiter, start) = (Limiter::default(), Instant::now());
        for i in 0..MAX_KEPT as u32 {
            let _ = limiter.attempt(
                address(i),
                &format!("user{i}"),
                start + Duration::from_micros(i.into()),
            );
        }
        assert_eq!(limiter.failures.lock().unwrap().len(), MAX_KEPT);
    }
}
