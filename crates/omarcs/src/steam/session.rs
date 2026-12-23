//! The saved sign-in: one file that only its owner can read.

use std::fs::{self, DirBuilder, File, OpenOptions, Permissions};
use std::io::{ErrorKind, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use base64::Engine;
use base64::prelude::BASE64_URL_SAFE_NO_PAD;
use chrono::Utc;
use fs2::FileExt;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::Problem;
use crate::config;

/// Deliberately without `Debug`, so it cannot end up in a message by accident.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub refresh_token: String,
    pub steam_id: String,
    pub account: String,
    pub cookies: Option<Cookies>,
    /// Steam stopped accepting the token, for example after a password change.
    #[serde(default)]
    pub refused: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cookies {
    pub login: String,
    pub session_id: String,
    pub expires_at: i64,
}

impl Session {
    pub fn new(refresh_token: String, account: String) -> Result<Self, Problem> {
        let steam_id = claims(&refresh_token)
            .and_then(|claims| claims["sub"].as_str().map(str::to_owned))
            .filter(|id| id.len() == 17 && id.bytes().all(|byte| byte.is_ascii_digit()))
            .ok_or(Problem::Changed("the sign-in it handed out is unreadable"))?;
        Ok(Self {
            refresh_token,
            steam_id,
            account,
            cookies: None,
            refused: false,
        })
    }

    /// When the sign-in runs out, about 200 days after it was made.
    pub fn expires_at(&self) -> Option<i64> {
        expiry(&self.refresh_token)
    }

    pub fn usable(&self) -> bool {
        !self.refused
            && self
                .expires_at()
                .is_none_or(|end| end > Utc::now().timestamp())
    }

    pub fn fresh_cookies(&self) -> Option<&Cookies> {
        self.cookies
            .as_ref()
            .filter(|cookies| cookies.expires_at > Utc::now().timestamp() + 300)
    }
}

impl Cookies {
    pub fn header(&self) -> String {
        format!(
            "steamLoginSecure={}; sessionid={}; Steam_Language=english",
            self.login, self.session_id
        )
    }
}

pub fn expiry(token: &str) -> Option<i64> {
    claims(token)?["exp"].as_i64()
}

/// What a Steam token says about itself. Not a check that it is genuine.
fn claims(token: &str) -> Option<Value> {
    let payload = token.split('.').nth(1)?;
    let bytes = BASE64_URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .ok()?;
    serde_json::from_slice(&bytes).ok()
}

#[derive(Clone)]
pub struct Vault {
    root: PathBuf,
}

impl Vault {
    pub fn new() -> Self {
        Self::at(config::state_home().join("omarcs/steam"))
    }

    pub fn at(root: PathBuf) -> Self {
        Self { root }
    }

    pub fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }

    pub fn load(&self) -> Option<Session> {
        serde_json::from_slice(&fs::read(self.path("session.json")).ok()?).ok()
    }

    pub fn save(&self, session: &Session) -> Result<(), Problem> {
        let _lock = self.lock()?;
        self.store(session)
    }

    /// Saves changes to a sign-in, unless it was removed or replaced meanwhile:
    /// signing out must not be undone by a check that was still running.
    pub fn update(&self, session: &Session) -> Result<(), Problem> {
        let _lock = self.lock()?;
        match self.load() {
            Some(saved) if saved.refresh_token == session.refresh_token => self.store(session),
            _ => Ok(()),
        }
    }

    /// Signing out removes everything read with the sign-in as well.
    pub fn clear(&self) -> Result<(), Problem> {
        let _lock = self.lock()?;
        for name in ["session.json", "history.json", "unreadable-page.html"] {
            match fs::remove_file(self.path(name)) {
                Err(error) if error.kind() != ErrorKind::NotFound => return Err(error.into()),
                _ => {}
            }
        }
        Ok(())
    }

    pub fn write(&self, name: &str, contents: &[u8]) -> Result<(), Problem> {
        self.prepare()?;
        let temporary = self.path(&format!("{name}.{}", super::random_hex(6)?));
        let result = write_private(&temporary, contents)
            .and_then(|()| fs::rename(&temporary, self.path(name)));
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        Ok(result?)
    }

    fn store(&self, session: &Session) -> Result<(), Problem> {
        let text = serde_json::to_vec(session).expect("a session is always valid JSON");
        self.write("session.json", &text)
    }

    fn prepare(&self) -> std::io::Result<()> {
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&self.root)?;
        fs::set_permissions(&self.root, Permissions::from_mode(0o700))
    }

    fn lock(&self) -> Result<File, Problem> {
        self.prepare()?;
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .mode(0o600)
            .open(self.path("lock"))?;
        file.lock_exclusive()?;
        Ok(file)
    }
}

fn write_private(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(path)?;
    file.write_all(contents)?;
    file.sync_all()
}

#[cfg(test)]
mod tests {
    use super::super::tests::{scratch, token};
    use super::*;

    fn mode(path: &Path) -> u32 {
        fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn only_the_owner_can_read_the_saved_sign_in() {
        let root = scratch("vault");
        // Even when the folder was there before with looser rights.
        fs::create_dir_all(&root).unwrap();
        fs::set_permissions(&root, Permissions::from_mode(0o755)).unwrap();
        let vault = Vault::at(root.clone());
        let session = Session::new(token(3600), "someone".into()).unwrap();
        vault.save(&session).unwrap();
        vault.save(&session).unwrap();
        assert_eq!(mode(&root), 0o700);
        assert_eq!(mode(&root.join("session.json")), 0o600);
        let names = fs::read_dir(&root)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(names.len(), 2, "nothing half-written is left: {names:?}");
        assert_eq!(vault.load().unwrap().steam_id, "76561198000000001");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn signing_out_is_final() {
        let root = scratch("sign-out");
        let vault = Vault::at(root.clone());
        let session = Session::new(token(3600), String::new()).unwrap();
        vault.save(&session).unwrap();
        vault.write("history.json", b"{}").unwrap();
        vault.clear().unwrap();
        assert!(!root.join("session.json").exists());
        assert!(!root.join("history.json").exists());
        // A check that was still running renews its cookies afterwards.
        vault.update(&session).unwrap();
        assert!(vault.load().is_none());
        vault.clear().unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn tokens_run_out() {
        assert!(Session::new(token(3600), String::new()).unwrap().usable());
        let old = Session::new(token(-1), String::new()).unwrap();
        assert!(!old.usable());
        assert!(Session::new("nonsense".into(), String::new()).is_err());
    }
}
