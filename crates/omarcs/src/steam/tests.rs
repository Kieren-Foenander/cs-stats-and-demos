//! Runs the whole way from scanning a code to a filled queue against a small
//! stand-in for Steam.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::prelude::BASE64_URL_SAFE_NO_PAD;

use super::history::tests::{page, row};
use super::session::{Cookies, Session};
use super::sign_in::{self, Stage};
use super::web::Hosts;
use super::*;

const ID: &str = "76561198000000001";

pub fn scratch(name: &str) -> PathBuf {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    std::env::temp_dir().join(format!("omarcs-{name}-{}-{stamp}", std::process::id()))
}

/// Shaped like Steam's tokens, and running out after this many seconds.
pub fn token(seconds: i64) -> String {
    let claims = json!({ "sub": ID, "exp": Utc::now().timestamp() + seconds }).to_string();
    format!("e30.{}.c2ln", BASE64_URL_SAFE_NO_PAD.encode(claims))
}

struct Request {
    path: String,
    cookie: String,
    body: String,
}

struct Reply(u16, Vec<(&'static str, String)>, String);

fn ok(body: impl ToString) -> Reply {
    Reply(200, vec![("x-eresult", "1".into())], body.to_string())
}

fn redirect(to: String) -> Reply {
    Reply(302, vec![("Location", to)], String::new())
}

type Log = Arc<Mutex<Vec<Request>>>;

/// Serves until the test ends. `answer` gets the request and its number.
fn fake_steam(answer: impl Fn(&str, &Request, usize) -> Reply + Send + 'static) -> (String, Log) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let log = Log::default();
    let (seen, address) = (Arc::clone(&log), base.clone());
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(stream);
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let path = line.split(' ').nth(1).unwrap_or_default().to_owned();
            let mut headers = HashMap::new();
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                let Some((name, value)) = line.split_once(':') else {
                    break;
                };
                headers.insert(name.to_lowercase(), value.trim().to_owned());
            }
            let length = headers
                .get("content-length")
                .map_or(0, |length| length.parse().unwrap());
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let request = Request {
                path,
                cookie: headers.remove("cookie").unwrap_or_default(),
                body: String::from_utf8(body).unwrap(),
            };
            let Reply(status, headers, body) =
                answer(&address, &request, seen.lock().unwrap().len());
            seen.lock().unwrap().push(request);
            let mut stream = reader.into_inner();
            let mut head = format!(
                "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n",
                body.len()
            );
            for (name, value) in headers {
                head.push_str(&format!("{name}: {value}\r\n"));
            }
            let _ = write!(stream, "{head}\r\n{body}");
        }
    });
    (base, log)
}

/// The part of the sign-in after the phone approved.
fn finalize(base: &str, request: &Request) -> Option<Reply> {
    if request.path.starts_with("/login-host/jwt/finalizelogin") {
        return Some(ok(json!({
            "steamID": ID,
            "transfer_info": [
                { "url": "https://store.steampowered.com/login/settoken", "params": { "nonce": "store", "auth": "a" } },
                { "url": format!("{base}/community/login/settoken"), "params": { "nonce": "n0", "auth": "a0" } },
            ],
        })));
    }
    request
        .path
        .starts_with("/community/login/settoken")
        .then(|| {
            let cookie = format!(
                "steamLoginSecure={ID}%7C%7C{}; Path=/; Secure",
                token(86400)
            );
            Reply(200, vec![("Set-Cookie", cookie)], "{\"result\":1}".into())
        })
}

fn days_ago(days: i64) -> String {
    (Utc::now() - TimeDelta::days(days))
        .format("%Y-%m-%d %H:%M:%S")
        .to_string()
}

fn signed_in_vault(name: &str) -> Vault {
    let vault = Vault::at(scratch(name));
    let mut session = Session::new(token(3600), "someone".into()).unwrap();
    session.cookies = Some(Cookies {
        login: "still-good".into(),
        session_id: "00ff".into(),
        expires_at: Utc::now().timestamp() + 7200,
    });
    vault.save(&session).unwrap();
    vault
}

fn check_now(base: &str, vault: &Vault) -> Check {
    check_with(
        &Web::with_hosts(Hosts::fake(base)),
        vault,
        true,
        Duration::ZERO,
    )
}

fn problem(check: Check) -> Problem {
    match check {
        Check::Failed(problem) => problem,
        _ => panic!("the check should have failed"),
    }
}

#[test]
fn from_scanning_a_code_to_a_filled_queue() {
    let refresh = token(200 * 86400);
    let handed_out = refresh.clone();
    let (base, log) = fake_steam(move |base, request, number| {
        if let Some(reply) = finalize(base, request) {
            return reply;
        }
        if request.path.contains("BeginAuthSessionViaQR") {
            return ok(json!({ "response": {
                "client_id": "11", "request_id": "cmVx", "interval": 0.05,
                "challenge_url": "https://s.team/q/1/11", "version": 1,
            }}));
        }
        if request.path.contains("PollAuthSessionStatus") {
            return ok(match number {
                1 => json!({ "response": { "had_remote_interaction": false } }),
                2 => {
                    json!({ "response": { "new_client_id": "12", "new_challenge_url": "https://s.team/q/1/12", "had_remote_interaction": false } })
                }
                3 => json!({ "response": { "had_remote_interaction": true } }),
                _ => {
                    json!({ "response": { "refresh_token": handed_out, "account_name": "someone", "had_remote_interaction": true } })
                }
            });
        }
        // A custom profile address, as many people have.
        if let Some(query) = request
            .path
            .strip_prefix(&format!("/community/profiles/{ID}/gcpd/730?"))
        {
            return redirect(format!("{base}/community/id/custom/gcpd/730?{query}"));
        }
        assert!(request.path.starts_with("/community/id/custom/gcpd/730?"));
        let premier = request.path.contains("tab=matchhistorypremier");
        if request.path.contains("continue_token=100") {
            assert!(request.path.contains("ajax=1"));
            assert!(request.path.contains("sessionid=abcdef0123456789abcdef01"));
            return ok(json!({
                "success": true, "continue_token": "90", "continue_text": days_ago(14)[..10],
                "html": "",
            }));
        }
        if request.path.contains("continue_token=90") {
            return ok(json!({
                "success": true, "continue_token": "80", "continue_text": days_ago(40)[..10],
                "html": row("Premier Nuke", &days_ago(20), Some("0010_1")),
            }));
        }
        if premier {
            let rows = row("Premier Ancient", &days_ago(0), Some("0030_1"))
                + &row("Premier Mirage", &days_ago(3), Some("0020_1"));
            return ok(page(&rows, Some(("100", &days_ago(7)[..10]))));
        }
        ok(page("", None))
    });

    let web = Web::with_hosts(Hosts::fake(&base));
    let vault = Vault::at(scratch("whole-way"));
    let mut shown = Vec::new();
    let mut show = |stage: Stage| {
        shown.push(match stage {
            Stage::Scan(url) => url.to_owned(),
            Stage::Approve => "approve".into(),
            Stage::Finishing => "finishing".into(),
        });
    };
    let left_over = sign_in::run(&web, &vault, &mut show, &|| true).unwrap();
    assert_eq!(left_over, None);
    assert_eq!(
        shown,
        [
            "https://s.team/q/1/11",
            "https://s.team/q/1/12",
            "approve",
            "finishing"
        ]
    );
    let session = vault.load().unwrap();
    assert_eq!((&*session.account, &*session.steam_id), ("someone", ID));
    {
        let log = log.lock().unwrap();
        assert!(log[3].body.contains("%2212%22"), "polls with the new id");
        let transfer = log.last().unwrap();
        assert!(transfer.body.contains("a0") && transfer.body.contains(ID));
    }

    let Check::Links(links) = check_now(&base, &vault) else {
        panic!("the history should be readable");
    };
    let mut state = AutoState {
        known_urls: vec!["http://replay9.valve.net/730/0020_1.dem.bz2".into()],
        ..AutoState::default()
    };
    autofetch::queue_links(&mut state, links);
    let queue = state
        .queue
        .iter()
        .map(|url| demo_name(url))
        .collect::<Vec<_>>();
    assert_eq!(
        queue,
        ["0010_1.dem", "0030_1.dem"],
        "oldest first, known one left out"
    );
    assert_eq!(state.status, "queued");

    // The token is for signing in only, the pages get the cookies.
    let mut pages = 0;
    for request in log.lock().unwrap().iter() {
        let to_sign_in = request.path.contains("finalizelogin");
        assert_eq!(request.body.contains(&refresh), to_sign_in);
        if request.path.contains("/gcpd/730") {
            pages += 1;
            assert!(
                request
                    .cookie
                    .contains("steamLoginSecure=76561198000000001%7C%7C")
            );
        }
    }
    assert_eq!(pages, 14, "seven pages, each after a redirect");

    // The next check only needs the newest week of each tab.
    let Check::Links(_) = check_now(&base, &vault) else {
        panic!("the history should be readable");
    };
    assert_eq!(log.lock().unwrap().len(), 4 + 1 + 2 + 14 + 10);
    let findings = Findings::load(&vault);
    assert_eq!(findings.listed.len(), 3, "older matches are remembered");
    let fates = demos(
        &findings,
        &state,
        &HashMap::from([("0010_1.dem".into(), "abc".into())]),
    );
    let fates = fates.iter().map(|demo| &demo["state"]).collect::<Vec<_>>();
    assert_eq!(fates, ["waiting", "skipped", "ready"]);
    std::fs::remove_dir_all(vault.path("")).unwrap();
}

#[test]
fn stale_cookies_are_renewed_once() {
    let (base, log) = fake_steam(|base, request, _| {
        finalize(base, request).unwrap_or_else(|| {
            if request.cookie.contains("still-good") {
                redirect("/login/home/?goto=%2Fmy%2Fgcpd%2F730".into())
            } else {
                ok(page("", None))
            }
        })
    });
    let vault = signed_in_vault("stale");
    assert!(matches!(check_now(&base, &vault), Check::Links(links) if links.is_empty()));
    let renewals = |log: &Log| {
        let log = log.lock().unwrap();
        log.iter()
            .filter(|request| request.path.contains("finalizelogin"))
            .count()
    };
    assert_eq!(renewals(&log), 1);
    check_now(&base, &vault);
    assert_eq!(renewals(&log), 1, "the new cookies are kept");
}

#[test]
fn a_sign_in_steam_ended_is_not_used_again() {
    let (base, _) = fake_steam(|_, request, _| {
        if request.path.contains("finalizelogin") {
            ok("{\"success\":false,\"error\":26}")
        } else {
            ok("<script>g_steamID = false;</script>")
        }
    });
    let vault = signed_in_vault("ended");
    assert_eq!(
        problem(check_now(&base, &vault)),
        Problem::SignedOut(Some(26))
    );
    assert!(!vault.load().unwrap().usable());
    assert!(matches!(check_now(&base, &vault), Check::NotSignedIn));
}

#[test]
fn too_many_requests_stop_checks_for_a_while() {
    let (base, log) = fake_steam(|_, _, _| Reply(429, Vec::new(), String::new()));
    let vault = signed_in_vault("too-many");
    assert_eq!(problem(check_now(&base, &vault)), Problem::TooMany);
    assert!(matches!(check_now(&base, &vault), Check::TooSoon(why) if why.contains("too many")));
    assert_eq!(log.lock().unwrap().len(), 1);
}

#[test]
fn a_changed_page_is_kept_without_its_session() {
    let (base, _) = fake_steam(|_, _, _| ok("<html>g_sessionID = \"feed\"; new design</html>"));
    let vault = signed_in_vault("changed");
    let problem = problem(check_now(&base, &vault));
    assert!(matches!(problem, Problem::Changed(_)));
    assert!(problem.to_string().contains("omarCS needs an update"));
    let kept = std::fs::read_to_string(vault.path("unreadable-page.html")).unwrap();
    assert!(kept.contains("new design") && !kept.contains("feed"));
}

#[test]
fn other_redirects_are_explained_or_refused() {
    let vault = signed_in_vault("elsewhere");
    let (base, _) = fake_steam(|_, _, _| redirect("/profiles/76561198000000001/".into()));
    assert_eq!(problem(check_now(&base, &vault)), Problem::Elsewhere);
    let (base, log) = fake_steam(|_, _, _| redirect("http://evil.test/id/x/gcpd/730".into()));
    assert_eq!(problem(check_now(&base, &vault)), Problem::Untrusted);
    assert_eq!(log.lock().unwrap().len(), 1);
}

#[test]
fn unattended_checks_keep_their_distance() {
    let now = Utc::now();
    let mut findings = Findings::default();
    assert!(!findings.too_soon(false, now));
    findings.checked_at = Some(now - TimeDelta::minutes(9));
    assert!(findings.too_soon(false, now));
    assert!(!findings.too_soon(true, now));
    assert!(!findings.too_soon(false, now + TimeDelta::minutes(2)));
    findings.wait_until = Some(now + TimeDelta::minutes(5));
    assert!(findings.too_soon(true, now));
}

#[test]
fn reasons_are_told_in_plain_words() {
    let state = AutoState {
        skipped: vec![autofetch::SkippedDemo {
            name: "1_2.dem.bz2".into(),
            reason: "downloading Valve replay: http status: 404".into(),
            ..Default::default()
        }],
        ..AutoState::default()
    };
    let why = |fresh| fate("1_2.dem", fresh, &state, &HashMap::new());
    assert_eq!(why(false).0, "skipped");
    assert!(why(false).1.contains("already deleted"));
    assert!(why(true).1.contains("not uploaded the demo yet"));
}
