//! Signing in by scanning a code with the Steam phone app, and turning that
//! sign-in into cookies for steamcommunity.com.
//!
//! These are the requests Steam's own sign-in page makes. No password is
//! involved: the phone approves, and Steam hands out a token for this device.

use std::thread;
use std::time::{Duration, Instant};

use chrono::Utc;
use serde_json::{Value, json};

use super::Problem;
use super::session::{self, Cookies, Session, Vault};
use super::web::{Web, on_host};

/// How the phone and Steam's list of devices name this sign-in.
const DEVICE: &str = "omarCS";
const WEB_BROWSER: u32 = 2;
const PATIENCE: Duration = Duration::from_secs(5 * 60);

pub enum Stage<'a> {
    /// Show this address as a code. Steam replaces it every now and then.
    Scan(&'a str),
    /// The code was scanned, the phone is asking for approval.
    Approve,
    Finishing,
}

struct Attempt {
    client_id: String,
    request_id: String,
    code: String,
    interval: Duration,
}

/// Waits for the phone, then saves the sign-in. `show` is called whenever
/// there is something new to tell, and `wanted` says whether to go on.
/// Being signed in without working cookies yet is not a failure: the sign-in
/// is kept and the problem returned, so nothing has to be scanned twice.
pub fn run(
    web: &Web,
    vault: &Vault,
    show: &mut dyn FnMut(Stage),
    wanted: &dyn Fn() -> bool,
) -> Result<Option<Problem>, Problem> {
    let mut attempt = begin(web)?;
    let started = Instant::now();
    show(Stage::Scan(&attempt.code));
    let mut scanned = false;
    let mut failures = 0;
    let mut session = loop {
        if !wait(attempt.interval, wanted) {
            return Err(Problem::Cancelled);
        }
        if started.elapsed() > PATIENCE {
            return Err(Problem::CodeExpired);
        }
        let answer = match poll(web, &attempt) {
            // A dropped connection should not cost the person another scan.
            Err(Problem::Offline(_) | Problem::Down(_)) if failures < 3 => {
                failures += 1;
                continue;
            }
            answer => answer?,
        };
        failures = 0;
        if let Some(session) = approved(&answer)? {
            break session;
        }
        if let Some(id) = text(&answer, "new_client_id") {
            attempt.client_id = id;
        }
        if let Some(code) = text(&answer, "new_challenge_url") {
            attempt.code = code;
            show(Stage::Scan(&attempt.code));
        }
        if !scanned && answer["had_remote_interaction"] == true {
            scanned = true;
            show(Stage::Approve);
        }
    };
    if !wanted() {
        return Err(Problem::Cancelled);
    }
    show(Stage::Finishing);
    vault.clear()?;
    vault.save(&session)?;
    match renew(web, vault, &mut session) {
        Ok(()) => Ok(None),
        Err(problem) => Ok(Some(problem)),
    }
}

/// Sleeps in small steps, so cancelling is noticed at once.
fn wait(duration: Duration, wanted: &dyn Fn() -> bool) -> bool {
    let end = Instant::now() + duration;
    while Instant::now() < end {
        if !wanted() {
            return false;
        }
        thread::sleep(Duration::from_millis(100).min(duration));
    }
    wanted()
}

fn begin(web: &Web) -> Result<Attempt, Problem> {
    let input = json!({
        "device_details": { "device_friendly_name": DEVICE, "platform_type": WEB_BROWSER },
        "website_id": "Community",
    });
    let (result, answer) = web.sign_in_service("BeginAuthSessionViaQR", &input)?;
    accepted(result)?;
    let field = |name| text(&answer, name).ok_or(Problem::Changed("no sign-in code was sent"));
    Ok(Attempt {
        client_id: field("client_id")?,
        request_id: field("request_id")?,
        code: field("challenge_url")?,
        interval: Duration::from_secs_f64(
            answer["interval"].as_f64().unwrap_or(5.0).clamp(0.05, 15.0),
        ),
    })
}

fn poll(web: &Web, attempt: &Attempt) -> Result<Value, Problem> {
    let input = json!({ "client_id": attempt.client_id, "request_id": attempt.request_id });
    let (result, answer) = web.sign_in_service("PollAuthSessionStatus", &input)?;
    match result {
        // Steam forgets about codes nobody approved.
        9 | 27 => Err(Problem::CodeExpired),
        result => accepted(result).map(|()| answer),
    }
}

fn approved(answer: &Value) -> Result<Option<Session>, Problem> {
    text(answer, "refresh_token")
        .map(|token| Session::new(token, text(answer, "account_name").unwrap_or_default()))
        .transpose()
}

/// Steam sends its long numbers as text, but accepts and sends plain ones too.
fn text(answer: &Value, name: &str) -> Option<String> {
    match &answer[name] {
        Value::String(value) if !value.is_empty() => Some(value.clone()),
        Value::Number(value) => Some(value.to_string()),
        _ => None,
    }
}

/// Steam's result numbers: 1 is success.
fn accepted(result: i64) -> Result<(), Problem> {
    match result {
        1 => Ok(()),
        25 | 84 => Err(Problem::TooMany),
        // General failure, not connected, busy, timed out, unavailable, try another server.
        2 | 3 | 10 | 16 | 20 | 48 => Err(Problem::Unavailable),
        other => Err(Problem::Refused(other)),
    }
}

/// Gets new cookies for the saved sign-in. They last about a day.
pub fn renew(web: &Web, vault: &Vault, session: &mut Session) -> Result<(), Problem> {
    let result = cookies(web, session);
    if let Err(Problem::SignedOut(_)) = &result {
        session.refused = true;
        session.cookies = None;
        vault.update(session)?;
    }
    session.cookies = Some(result?);
    vault.update(session)
}

fn cookies(web: &Web, session: &Session) -> Result<Cookies, Problem> {
    if !session.usable() {
        return Err(Problem::SignedOut(None));
    }
    let session_id = super::random_hex(12)?;
    let answer = web.post(
        &format!("{}/jwt/finalizelogin", web.hosts.login),
        &[
            ("nonce", &session.refresh_token),
            ("sessionid", &session_id),
            ("redir", "https://steamcommunity.com/login/home/?goto="),
        ],
    )?;
    let body = serde_json::from_str::<Value>(&answer.body)
        .map_err(|_| Problem::Changed("the sign-in answer is not readable"))?;
    if let Some(code) = body["error"].as_i64().filter(|code| *code != 1) {
        return Err(match accepted(code) {
            Err(Problem::Refused(code)) => Problem::SignedOut(Some(code)),
            Err(problem) => problem,
            Ok(()) => Problem::SignedOut(Some(code)),
        });
    }
    // Steam offers a sign-in for each of its sites. Only this one is needed.
    let transfer = body["transfer_info"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|transfer| {
            transfer["url"]
                .as_str()
                .is_some_and(|url| on_host(&web.hosts.community, url))
        })
        .ok_or(Problem::Changed(
            "the sign-in answer leaves out steamcommunity.com",
        ))?;
    let mut fields = vec![("steamID", session.steam_id.as_str())];
    for (name, value) in transfer["params"].as_object().into_iter().flatten() {
        if let Some(value) = value.as_str() {
            fields.push((name, value));
        }
    }
    let url = transfer["url"].as_str().unwrap_or_default();
    let mut tries = 0;
    loop {
        tries += 1;
        match web
            .post(url, &fields)
            .map(|answer| login_cookie(&answer.cookies))
        {
            Ok(Some(login)) => {
                let expires_at = session::expiry(login.rsplit("%7C").next().unwrap_or_default())
                    .unwrap_or_else(|| Utc::now().timestamp() + 12 * 3600);
                return Ok(Cookies {
                    login,
                    session_id,
                    expires_at,
                });
            }
            Err(problem) if tries == 3 => return Err(problem),
            Ok(None) if tries == 3 => {
                return Err(Problem::Changed("it handed out no sign-in cookie"));
            }
            _ => thread::sleep(Duration::from_millis(500)),
        }
    }
}

fn login_cookie(cookies: &[String]) -> Option<String> {
    cookies
        .iter()
        .filter_map(|cookie| cookie.strip_prefix("steamLoginSecure="))
        .filter_map(|rest| rest.split(';').next())
        .find(|value| !value.is_empty() && *value != "deleted")
        .map(|value| value.replace('|', "%7C"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_cookie_that_signs_in() {
        let cookies = [
            "sessionid=abc; Path=/".to_owned(),
            "steamLoginSecure=7656%7C%7Cey.J.x; Path=/; Secure; HttpOnly".to_owned(),
        ];
        assert_eq!(login_cookie(&cookies).as_deref(), Some("7656%7C%7Cey.J.x"));
        assert_eq!(
            login_cookie(&["steamLoginSecure=deleted; Path=/".to_owned()]),
            None
        );
    }

    #[test]
    fn steams_result_numbers_are_told_apart() {
        assert!(accepted(1).is_ok());
        assert!(matches!(accepted(84), Err(Problem::TooMany)));
        assert!(matches!(accepted(20), Err(Problem::Unavailable)));
        assert!(matches!(accepted(5), Err(Problem::Refused(5))));
    }
}
