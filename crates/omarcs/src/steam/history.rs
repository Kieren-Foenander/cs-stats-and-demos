//! Reads the match history pages Steam keeps for every CS2 player at
//! steamcommunity.com/my/gcpd/730.
//!
//! A page shows about a week and carries a token for the week before it. Links
//! are taken from anywhere in the page and everything else is optional, so a
//! change in its looks costs details like the map name before it costs Demos.

use std::sync::LazyLock;
use std::thread;
use std::time::Duration;

use chrono::{DateTime, NaiveDate, NaiveDateTime, TimeDelta, Utc};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::Problem;
use super::session::{Session, Vault};
use super::sign_in;
use super::web::Web;
use crate::autofetch;

const TABS: [(&str, &str); 5] = [
    ("matchhistorypremier", "Premier"),
    ("matchhistorycompetitivepermap", "Competitive"),
    ("matchhistorywingman", "Wingman"),
    ("matchhistorycompetitive", "Competitive"),
    ("matchhistoryscrimmage", "Scrimmage"),
];
/// Weeks read per tab at most, in case the dates cannot be read.
const MAX_PAGES: usize = 8;

/// One match Steam offers a Demo for.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Listed {
    pub url: String,
    pub mode: String,
    pub map: Option<String>,
    pub played_at: Option<DateTime<Utc>>,
}

impl Listed {
    /// Played so recently that Steam may still be uploading the Demo.
    pub fn fresh(&self, now: DateTime<Utc>) -> bool {
        self.played_at
            .is_none_or(|played| now - played < TimeDelta::days(1))
    }
}

/// What one check found. A problem halfway keeps what was read before it.
#[derive(Default)]
pub struct Harvest {
    pub listed: Vec<Listed>,
    /// Matches shown without a Demo, because Steam has already deleted it.
    pub without_demo: usize,
    pub problem: Option<Problem>,
}

impl Harvest {
    fn add(&mut self, page: Page) {
        self.without_demo += page.rows.saturating_sub(page.listed.len());
        for listed in page.listed {
            if !self.listed.iter().any(|known| known.url == listed.url) {
                self.listed.push(listed);
            }
        }
    }
}

#[derive(Debug, Default)]
struct Page {
    rows: usize,
    listed: Vec<Listed>,
    /// The day this page goes back to.
    reaches: Option<DateTime<Utc>>,
    next: Option<String>,
}

fn pattern(text: &str) -> Regex {
    Regex::new(text).expect("a valid pattern")
}

static ROW: LazyLock<Regex> =
    LazyLock::new(|| pattern(r#"<td[^>]*class\s*=\s*["'][^"']*\bval_left\b"#));
static SCOREBOARD: LazyLock<Regex> = LazyLock::new(|| pattern("csgo_scoreboard_inner_right"));
static CELL: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?s)<td[^>]*>(.*?)</td>"));
static TAG: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?s)<[^>]*>"));
static MODE: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"^(?:(?:Ranked|Premier|Competitive|Wingman|Scrimmage)\s+)+"));
static PLAYED: LazyLock<Regex> = LazyLock::new(|| pattern(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}"));
static NEXT: LazyLock<Regex> = LazyLock::new(|| pattern(r#"g_sGcContinueToken\s*=\s*["']?(\d+)"#));
static NEXT_DAY: LazyLock<Regex> =
    LazyLock::new(|| pattern(r#"load_more_button_continue_text[^>]*>\s*(\d{4}-\d{2}-\d{2})"#));
static SESSION: LazyLock<Regex> =
    LazyLock::new(|| pattern(r#"g_sessionID\s*=\s*["']([^"']+)["']"#));
static SIGNED_OUT: LazyLock<Regex> = LazyLock::new(|| pattern(r"g_steamID\s*=\s*false"));
/// Anything that says this is a page of personal game data, matches or not.
static KNOWN_PAGE: LazyLock<Regex> = LazyLock::new(|| {
    pattern("personaldata_elements_container|generic_kv_table|tabid_matchhistory|csgo_scoreboard")
});

fn day(text: &str) -> Option<DateTime<Utc>> {
    let day = NaiveDate::parse_from_str(text.trim(), "%Y-%m-%d").ok()?;
    Some(day.and_hms_opt(0, 0, 0)?.and_utc())
}

fn played(text: &str) -> Option<DateTime<Utc>> {
    let found = PLAYED.find(text)?.as_str();
    Some(
        NaiveDateTime::parse_from_str(found, "%Y-%m-%d %H:%M:%S")
            .ok()?
            .and_utc(),
    )
}

fn map_name(row: &str) -> Option<String> {
    CELL.captures_iter(row)
        .map(|cell| TAG.replace_all(&cell[1], " ").trim().to_owned())
        .find(|text| !text.is_empty())
        .filter(|text| text.len() < 60 && !PLAYED.is_match(text) && !text.contains(':'))
        .map(|text| MODE.replace(&text, "").into_owned())
        .filter(|text| !text.is_empty())
}

/// Finds the matches in a whole page, or in the part sent for an older week.
fn read_matches(html: &str, mode: &str) -> Result<Page, Problem> {
    let starts = ROW.find_iter(html).map(|row| row.end()).collect::<Vec<_>>();
    let mut page = Page {
        rows: starts.len(),
        ..Page::default()
    };
    let mut readable = 0;
    for (index, start) in starts.iter().enumerate() {
        let end = starts.get(index + 1).copied().unwrap_or(html.len());
        let row = &html[*start..end];
        // The scoreboard holds player names, which could contain anything.
        let row = &row[..SCOREBOARD
            .find(row)
            .map_or(row.len(), |found| found.start())];
        let played = played(row);
        readable += usize::from(played.is_some());
        page.reaches = page.reaches.into_iter().chain(played).min();
        // The cell this row starts with is not closed until its table ends.
        let details = row.find('>').map_or(row, |end| &row[end + 1..]);
        if let Some(url) = autofetch::extract_replay_urls(row.as_bytes()).pop() {
            page.listed.push(Listed {
                url,
                mode: mode.to_owned(),
                map: map_name(details),
                played_at: played,
            });
        }
    }
    // Links outside any row still count, they only lack a map and a date.
    for url in autofetch::extract_replay_urls(html.as_bytes()) {
        if !page.listed.iter().any(|listed| listed.url == url) {
            page.listed.push(Listed {
                url,
                mode: mode.to_owned(),
                map: None,
                played_at: None,
            });
        }
    }
    if page.rows > 0 && readable == 0 && page.listed.is_empty() {
        return Err(Problem::Changed(
            "there are matches, but no dates or Demos in them",
        ));
    }
    Ok(page)
}

fn read_page(html: &str, mode: &str) -> Result<Page, Problem> {
    let mut page = read_matches(html, mode)?;
    if page.rows == 0 && page.listed.is_empty() && !KNOWN_PAGE.is_match(html) {
        let text = html.to_lowercase();
        return Err(
            if text.contains("temporarily unavailable") || text.contains("try again later") {
                Problem::Unavailable
            } else {
                Problem::Changed("there is no match history in it")
            },
        );
    }
    page.next = NEXT.captures(html).map(|found| found[1].to_owned());
    if let Some(found) = NEXT_DAY.captures(html) {
        page.reaches = day(&found[1]);
    }
    Ok(page)
}

/// An older week, which Steam sends as JSON with the rows in it.
fn read_older(body: &str, mode: &str) -> Result<Page, Problem> {
    let answer = serde_json::from_str::<Value>(body)
        .map_err(|_| Problem::Changed("older matches arrive in an unknown form"))?;
    if answer["success"] != true && answer["success"] != 1 {
        return Err(Problem::Unavailable);
    }
    let mut page = read_matches(answer["html"].as_str().unwrap_or_default(), mode)?;
    page.next = match &answer["continue_token"] {
        Value::String(token) if token.bytes().all(|byte| byte.is_ascii_digit()) => {
            Some(token.clone()).filter(|token| !token.is_empty() && token != "0")
        }
        Value::Number(token) => Some(token.to_string()).filter(|token| token != "0"),
        _ => None,
    };
    if let Some(found) = answer["continue_text"].as_str().and_then(day) {
        page.reaches = Some(found);
    }
    Ok(page)
}

pub struct Reader<'a> {
    pub web: &'a Web,
    pub vault: &'a Vault,
    pub session: &'a mut Session,
    /// Wait between two requests, so Steam is not hurried.
    pub pause: Duration,
}

impl Reader<'_> {
    /// Every match with a Demo since the given moment, newest first.
    pub fn harvest(&mut self, since: DateTime<Utc>) -> Harvest {
        let mut harvest = Harvest::default();
        for (tab, mode) in TABS {
            match self.read_tab(tab, mode, since, &mut harvest) {
                Ok(()) => {}
                // Asking for the next tab would only make these worse.
                Err(
                    problem @ (Problem::SignedOut(_)
                    | Problem::TooMany
                    | Problem::Offline(_)
                    | Problem::Down(_)
                    | Problem::Untrusted),
                ) => {
                    harvest.problem = Some(problem);
                    break;
                }
                Err(problem) => {
                    harvest.problem.get_or_insert(problem);
                }
            }
        }
        harvest
            .listed
            .sort_by_key(|listed| std::cmp::Reverse(listed.played_at));
        harvest
    }

    fn read_tab(
        &mut self,
        tab: &str,
        mode: &str,
        since: DateTime<Utc>,
        harvest: &mut Harvest,
    ) -> Result<(), Problem> {
        let first = self.fetch(&format!("tab={tab}"))?;
        let mut page = self.keep_unreadable(&first, read_page(&first, mode))?;
        let session_id = SESSION
            .captures(&first)
            .map(|found| found[1].to_owned())
            .filter(|id| id.bytes().all(|byte| byte.is_ascii_alphanumeric()))
            .or_else(|| {
                let cookies = self.session.cookies.as_ref();
                cookies.map(|cookies| cookies.session_id.clone())
            })
            .unwrap_or_default();
        for left in (0..MAX_PAGES).rev() {
            let all_deleted = page.rows > 0 && page.listed.is_empty();
            let far_enough = page.reaches.is_some_and(|reaches| reaches < since);
            let next = page.next.take();
            harvest.add(page);
            let Some(next) = next.filter(|_| left > 0 && !all_deleted && !far_enough) else {
                break;
            };
            let older = self.fetch(&format!(
                "tab={tab}&ajax=1&continue_token={next}&sessionid={session_id}"
            ))?;
            page = self.keep_unreadable(&older, read_older(&older, mode))?;
            // The same token again would go round in circles.
            page.next = page.next.filter(|token| *token != next);
        }
        Ok(())
    }

    /// Reads one page, renewing the cookies once if Steam does not accept them.
    fn fetch(&mut self, query: &str) -> Result<String, Problem> {
        let mut renewed = self.session.fresh_cookies().is_none();
        if renewed {
            sign_in::renew(self.web, self.vault, self.session)?;
        }
        loop {
            thread::sleep(self.pause);
            match self.follow(query) {
                Err(Problem::SignedOut(_)) if !renewed => {
                    renewed = true;
                    sign_in::renew(self.web, self.vault, self.session)?;
                }
                answer => return answer,
            }
        }
    }

    fn follow(&self, query: &str) -> Result<String, Problem> {
        let community = &self.web.hosts.community;
        let cookies = self
            .session
            .cookies
            .as_ref()
            .map(|cookies| cookies.header());
        let cookies = cookies.unwrap_or_default();
        let mut url = format!(
            "{community}/profiles/{}/gcpd/730?l=english&{query}",
            self.session.steam_id
        );
        for _ in 0..4 {
            let answer = self.web.get(&url, &cookies)?;
            if let Some(location) = answer.location.filter(|_| answer.status / 100 == 3) {
                url = if location.starts_with('/') && !location.starts_with("//") {
                    format!("{community}{location}")
                } else {
                    location
                };
                let path = url.split('?').next().unwrap_or_default();
                if path.contains("/login") {
                    return Err(Problem::SignedOut(None));
                }
                // People with a custom address are sent on to it.
                if !path.trim_end_matches('/').ends_with("/gcpd/730") {
                    return Err(if self.web.hosts.trusted(&url) {
                        Problem::Elsewhere
                    } else {
                        Problem::Untrusted
                    });
                }
                continue;
            }
            if answer.status != 200 {
                return Err(if answer.status == 401 {
                    Problem::SignedOut(None)
                } else {
                    Problem::Down(answer.status)
                });
            }
            if SIGNED_OUT.is_match(&answer.body) {
                return Err(Problem::SignedOut(None));
            }
            return Ok(answer.body);
        }
        Err(Problem::Elsewhere)
    }

    /// Keeps a page omarCS could not make sense of, so it can be looked into.
    fn keep_unreadable(&self, body: &str, page: Result<Page, Problem>) -> Result<Page, Problem> {
        if matches!(page, Err(Problem::Changed(_))) {
            let safe = SESSION.replace_all(body, "g_sessionID = \"\"");
            let _ = self.vault.write("unreadable-page.html", safe.as_bytes());
        }
        page
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn row(map: &str, played: &str, demo: Option<&str>) -> String {
        let link = demo.map_or_else(String::new, |demo| {
            format!(
                r#"<tr><td class="csgo_scoreboard_cell_noborder">
                    <a target="_blank" href="http://replay271.valve.net/730/{demo}.dem.bz2">
                        <div class="btnv6_blue_hoverfade btn_medium csgo_scoreboard_btn_gotv">Download Replay</div>
                    </a></td></tr>"#
            )
        });
        format!(
            r#"<tr>
    <td class="val_left">
        <img src="map.jpg" width="200" height="112" border="0"/>
        <table class="csgo_scoreboard_inner_left">
            <tr><td>
                {map}            </td></tr>
            <tr><td>
                {played} GMT            </td></tr>
            <tr><td>Wait Time: 00:45</td></tr>
            <tr><td>Match Duration: 26:34</td></tr>
            {link}
        </table><br/><br/>
    </td>
    <td><table class="csgo_scoreboard_inner_right">
        <tr><th class="inner_name">Player Name</th><th>Ping</th></tr>
        <tr><td class="inner_name"><a class="linkTitle">2020-01-01 00:00:00 http://replay1.valve.net/730/trick</a></td><td>20</td></tr>
        <tr><td colspan="8" class="csgo_scoreboard_score">3 : 13</td></tr>
    </table></td>
</tr>"#
        )
    }

    pub fn page(rows: &str, next: Option<(&str, &str)>) -> String {
        let more = next.map_or_else(String::new, |(token, day)| {
            format!(
                r#"<script>var g_sGcContinueToken = '{token}'; function f() {{ alert('Personal data is temporarily unavailable. Please try again later.'); }}</script>
<div class="load_more_history_area"><div id="load_more_button_continue_text" class="returnLink">{day}</div></div>"#
            )
        });
        format!(
            r#"<html><script>
g_sessionID = "abcdef0123456789abcdef01";
g_steamID = "76561198000000001";</script>
<div id="personaldata_elements_container"><table class="generic_kv_table csgo_scoreboard_root">
<tr><th class="col_left">Map</th><th>Match Results</th></tr>{rows}</table></div>{more}</html>"#
        )
    }

    #[test]
    fn reads_matches_with_map_date_and_demo() {
        let rows = row("Premier Ancient", "2026-12-20 10:11:12", Some("0038_01"))
            + &row("Competitive Dust II", "2026-12-18 08:00:00", None);
        let read = read_page(&page(&rows, Some(("3823", "2026-12-14"))), "Premier").unwrap();
        assert_eq!(read.rows, 2);
        assert_eq!(
            read.listed,
            [Listed {
                url: "http://replay271.valve.net/730/0038_01.dem.bz2".into(),
                mode: "Premier".into(),
                map: Some("Ancient".into()),
                played_at: played("2026-12-20 10:11:12"),
            }]
        );
        assert_eq!(read.next.as_deref(), Some("3823"));
        assert_eq!(read.reaches, day("2026-12-14"));
    }

    #[test]
    fn links_survive_a_page_that_looks_different() {
        let html = r#"<main class="csgo_scoreboard"><article>Nuke <a href='https://replay9.valve.net/730/1_2.dem.bz2'>Get</a>
            <a href="https://replay9.valve.net.evil.test/730/3_4.dem.bz2">Get</a></article></main>"#;
        let read = read_page(html, "Wingman").unwrap();
        assert_eq!(read.listed.len(), 1);
        assert_eq!(read.listed[0].map, None);
    }

    #[test]
    fn an_empty_week_is_not_a_problem() {
        let read = read_page(&page("", Some(("5", "2026-12-14"))), "Premier").unwrap();
        assert_eq!((read.rows, read.listed.len()), (0, 0));
        assert_eq!(read.next.as_deref(), Some("5"));
    }

    #[test]
    fn says_when_the_page_is_not_understood() {
        let changed = |html: &str| matches!(read_page(html, "Premier"), Err(Problem::Changed(_)));
        assert!(changed("<html><div id=\"app\"></div></html>"));
        assert!(changed(
            "<table class=\"generic_kv_table\"><td class=\"val_left\">who knows</td></table>"
        ));
        assert!(matches!(
            read_page("Match history is temporarily unavailable.", "Premier"),
            Err(Problem::Unavailable)
        ));
    }

    #[test]
    fn older_weeks_arrive_as_json() {
        let html = row("Wingman Overpass", "2026-12-10 10:11:12", Some("0037_01"));
        let body = serde_json::json!({
            "success": true, "html": html, "continue_token": "37", "continue_text": "2026-12-07",
        });
        let read = read_older(&body.to_string(), "Wingman").unwrap();
        assert_eq!(read.listed[0].map.as_deref(), Some("Overpass"));
        assert_eq!(read.next.as_deref(), Some("37"));
        assert_eq!(read.reaches, day("2026-12-07"));
        assert!(matches!(
            read_older("{\"success\":false}", "Wingman"),
            Err(Problem::Unavailable)
        ));
        assert!(matches!(
            read_older("<html>", "Wingman"),
            Err(Problem::Changed(_))
        ));
        let last = read_older("{\"success\":true,\"html\":\"\"}", "Wingman").unwrap();
        assert_eq!(last.next, None);
    }
}
