//! What the website can see and ask for. Tokens and cookies stay out of it.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;

use anyhow::{Result, bail};
use chrono::DateTime;
use serde_json::{Value, json};

use super::session::Vault;
use super::sign_in::{self, Stage};
use super::web::Web;
use super::{Findings, Problem, analysed, code_squares, demos, fetch_status, signed_in};
use crate::{autofetch, config};

#[derive(Default)]
pub struct Desk {
    login: Mutex<Login>,
    fetching: AtomicBool,
    /// Why the last fetch started here did not finish.
    failure: Mutex<String>,
}

#[derive(Default)]
struct Login {
    /// Counts sign-ins, so an older one notices that it was replaced.
    turn: u64,
    stage: &'static str,
    code: String,
    message: String,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|lock| lock.into_inner())
}

impl Desk {
    pub fn status(&self) -> Value {
        let vault = Vault::new();
        let session = vault.load();
        let findings = Findings::load(&vault);
        let state = autofetch::load_state();
        let (busy, step) = fetch_status(&state);
        let busy = busy || self.fetching.load(Ordering::Relaxed);
        let failure = lock(&self.failure).clone();
        let error = if failure.is_empty() {
            state.error.clone()
        } else {
            failure
        };
        json!({
            "signedIn": session.as_ref().is_some_and(|session| session.usable()),
            "ended": session.as_ref().is_some_and(|session| !session.usable()),
            "account": session.as_ref().map(|session| &session.account),
            "until": session.as_ref().and_then(|session| session.expires_at())
                .and_then(|end| DateTime::from_timestamp(end, 0)),
            "otherAccount": session.as_ref().is_some_and(|session| {
                config::detect_active_steam_id(None).is_some_and(|id| id != session.steam_id)
            }),
            "login": self.login(),
            "checkedAt": findings.checked_at,
            "problem": findings.problem,
            "withoutDemo": findings.without_demo,
            "busy": busy,
            "step": if busy && step.is_empty() { "Starting" } else { step },
            "error": if busy { String::new() } else { error },
            "demos": session.map(|_| demos(&findings, &state, &analysed())),
        })
    }

    fn login(&self) -> Value {
        let login = lock(&self.login);
        if login.stage.is_empty() {
            return Value::Null;
        }
        let (size, squares) = code_squares(&login.code);
        json!({
            "stage": login.stage,
            "message": login.message,
            "link": login.code,
            "size": size,
            "squares": squares.iter().map(|dark| if *dark { '1' } else { '0' }).collect::<String>(),
        })
    }

    /// Does what a button on the page asks for, then reports how things are.
    pub fn act(self: &Arc<Self>, action: &str) -> Result<Value> {
        match action {
            "login" => self.sign_in(),
            "cancel" => self.end_login(),
            "logout" => {
                self.end_login();
                Vault::new().clear()?;
            }
            "fetch" => self.fetch()?,
            _ => bail!("there is no such action"),
        }
        Ok(self.status())
    }

    fn end_login(&self) {
        let mut login = lock(&self.login);
        *login = Login {
            turn: login.turn + 1,
            ..Login::default()
        };
    }

    fn sign_in(self: &Arc<Self>) {
        self.end_login();
        let turn = {
            let mut login = lock(&self.login);
            login.stage = "starting";
            login.turn
        };
        let desk = Arc::clone(self);
        thread::spawn(move || {
            let current = || lock(&desk.login).turn == turn;
            let update = |stage: &'static str, code: Option<&str>, message: String| {
                let mut login = lock(&desk.login);
                if login.turn == turn {
                    login.stage = stage;
                    login.message = message;
                    if let Some(code) = code {
                        code.clone_into(&mut login.code);
                    }
                }
            };
            let mut show = |stage: Stage| match stage {
                Stage::Scan(code) => update("scan", Some(code), String::new()),
                Stage::Approve => update("approve", None, String::new()),
                Stage::Finishing => update("finishing", None, String::new()),
            };
            match sign_in::run(&Web::new(), &Vault::new(), &mut show, &current) {
                Ok(None) => update("", None, String::new()),
                Ok(Some(problem)) | Err(problem) if problem != Problem::Cancelled => {
                    update("failed", Some(""), problem.to_string());
                }
                _ => {}
            }
        });
    }

    fn fetch(self: &Arc<Self>) -> Result<()> {
        if !signed_in() {
            bail!("Sign in to Steam first.");
        }
        if self.fetching.swap(true, Ordering::Relaxed) {
            return Ok(());
        }
        lock(&self.failure).clear();
        let desk = Arc::clone(self);
        thread::spawn(move || {
            if let Err(problem) = autofetch::fetch_now() {
                *lock(&desk.failure) = format!("{problem:#}");
            }
            desk.fetching.store(false, Ordering::Relaxed);
        });
        Ok(())
    }
}
