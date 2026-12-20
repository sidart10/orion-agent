//! Onboarding module — environment-setup wizard backend.
//!
//! Phase 0.5a — Data Contract:
//!   - `state` — canonical `OnboardingState` storage struct (this task, IMPL-044)
//!
//! Phase 8 will append:
//!   - `rescanner` — startup re-detection + manual Re-scan button (IMPL-049)

pub mod state;
