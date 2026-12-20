//! Native execution proof for the production host-process supervisor.
//!
//! Path inclusion keeps this narrow platform test independent from unrelated
//! application-library loader imports while compiling the production module
//! with its real `cfg(test)` hooks and platform-specific process boundaries.

#[path = "../src/sidecar/host_process.rs"]
mod host_process;
