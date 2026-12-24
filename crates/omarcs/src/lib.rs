//! What omarCS knows about a Demo. The desktop program uses all of it; the
//! website on the internet runs the shared part in the visitor's browser.

pub mod answers;
pub mod ballistics;
#[cfg(target_family = "wasm")]
mod browser;
pub mod coaching;
pub mod duels;
pub mod geometry;
pub mod highlights;
pub mod hitbox;
pub mod insights;
pub mod loaded;
pub mod match_facts;
pub mod mechanics;
pub mod metrics;
pub mod parser_adapter;
pub mod replay;
pub mod report;
pub mod spray;
pub mod ticks;

#[cfg(not(target_family = "wasm"))]
pub mod application;
#[cfg(not(target_family = "wasm"))]
pub mod autofetch;
#[cfg(not(target_family = "wasm"))]
pub mod bunzip;
#[cfg(not(target_family = "wasm"))]
pub mod config;
#[cfg(not(target_family = "wasm"))]
pub mod game_files;
#[cfg(not(target_family = "wasm"))]
pub mod movie;
#[cfg(not(target_family = "wasm"))]
pub mod serve;
#[cfg(not(target_family = "wasm"))]
pub mod steam;
#[cfg(not(target_family = "wasm"))]
pub mod storage;
