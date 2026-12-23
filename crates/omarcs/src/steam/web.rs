//! Requests to Steam. Tokens and cookies only ever leave through here, and
//! only to the hosts below.

use std::io::Read;
use std::time::Duration;

use serde_json::{Value, json};

use super::Problem;

const MAX_PAGE_BYTES: u64 = 16 * 1024 * 1024;
const USER_AGENT: &str = concat!(
    "Mozilla/5.0 (X11; Linux x86_64) omarCS/",
    env!("CARGO_PKG_VERSION")
);

pub struct Hosts {
    pub api: String,
    pub login: String,
    pub community: String,
}

impl Hosts {
    pub fn steam() -> Self {
        Self {
            api: "https://api.steampowered.com".to_owned(),
            login: "https://login.steampowered.com".to_owned(),
            community: "https://steamcommunity.com".to_owned(),
        }
    }

    /// Everything on one local server, for trying things out without an account.
    #[cfg(any(test, feature = "fake-steam"))]
    pub fn fake(base: &str) -> Self {
        Self {
            api: format!("{base}/api"),
            login: format!("{base}/login-host"),
            community: format!("{base}/community"),
        }
    }

    fn current() -> Self {
        #[cfg(feature = "fake-steam")]
        if let Ok(base) = std::env::var("OMARCS_FAKE_STEAM") {
            return Self::fake(&base);
        }
        Self::steam()
    }

    /// The host must be followed by its path, which rules out other ports,
    /// user names in front and longer host names.
    pub fn trusted(&self, url: &str) -> bool {
        [&self.api, &self.login, &self.community]
            .iter()
            .any(|host| on_host(host, url))
    }
}

pub fn on_host(host: &str, url: &str) -> bool {
    url.strip_prefix(host)
        .is_some_and(|rest| rest.starts_with('/'))
}

pub struct Answer {
    pub status: u16,
    /// Steam's own result number, 1 for success.
    pub result: Option<i64>,
    pub location: Option<String>,
    pub cookies: Vec<String>,
    pub body: String,
}

pub struct Web {
    pub hosts: Hosts,
    agent: ureq::Agent,
}

impl Web {
    pub fn new() -> Self {
        Self::with_hosts(Hosts::current())
    }

    pub fn with_hosts(hosts: Hosts) -> Self {
        let agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(30)))
            .https_only(hosts.api.starts_with("https://"))
            // Redirects come back to us, so each address can be checked first.
            .max_redirects(0)
            .http_status_as_error(false)
            .user_agent(USER_AGENT)
            .build()
            .into();
        Self { hosts, agent }
    }

    pub fn get(&self, url: &str, cookies: &str) -> Result<Answer, Problem> {
        self.check(url)?;
        let request = self
            .agent
            .get(url)
            .header("Accept-Language", "en")
            .header("Cookie", cookies);
        read(request.call())
    }

    /// Sends a form the way Steam's own sign-in page does.
    pub fn post(&self, url: &str, fields: &[(&str, &str)]) -> Result<Answer, Problem> {
        self.check(url)?;
        let boundary = format!("omarcs{}", super::random_hex(12)?);
        let mut body = String::new();
        for (name, value) in fields {
            body.push_str(&format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n"
            ));
        }
        body.push_str(&format!("--{boundary}--\r\n"));
        let request = self
            .agent
            .post(url)
            .header("Origin", "https://steamcommunity.com")
            .header("Referer", "https://steamcommunity.com/")
            .header("Accept", "application/json, text/plain, */*")
            .header(
                "Content-Type",
                format!("multipart/form-data; boundary={boundary}"),
            );
        read(request.send(body.as_bytes()))
    }

    /// One call to Steam's sign-in service: its result number and response.
    pub fn sign_in_service(&self, method: &str, input: &Value) -> Result<(i64, Value), Problem> {
        let url = format!(
            "{}/IAuthenticationService/{method}/v1/",
            self.hosts.api.as_str()
        );
        self.check(&url)?;
        let request = self
            .agent
            .post(&url)
            .header("Origin", "https://steamcommunity.com");
        let answer = read(request.send_form([("input_json", input.to_string())]))?;
        if answer.status != 200 {
            return Err(Problem::Down(answer.status));
        }
        let body = serde_json::from_str::<Value>(&answer.body)
            .map_err(|_| Problem::Changed("the sign-in answer is not readable"))?;
        let response = body.get("response").cloned().unwrap_or_else(|| json!({}));
        Ok((answer.result.unwrap_or(1), response))
    }

    fn check(&self, url: &str) -> Result<(), Problem> {
        if self.hosts.trusted(url) {
            Ok(())
        } else {
            Err(Problem::Untrusted)
        }
    }
}

fn read(
    response: Result<ureq::http::Response<ureq::Body>, ureq::Error>,
) -> Result<Answer, Problem> {
    let mut response = response.map_err(|error| Problem::Offline(error.to_string()))?;
    let status = response.status().as_u16();
    if status == 429 {
        return Err(Problem::TooMany);
    }
    if status >= 500 {
        return Err(Problem::Down(status));
    }
    let header = |name: &str| {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned)
    };
    let result = header("x-eresult").and_then(|value| value.parse().ok());
    let location = header("location");
    let cookies = response
        .headers()
        .get_all("set-cookie")
        .iter()
        .filter_map(|value| value.to_str().ok().map(str::to_owned))
        .collect();
    let mut body = Vec::new();
    response
        .body_mut()
        .as_reader()
        .take(MAX_PAGE_BYTES)
        .read_to_end(&mut body)
        .map_err(|error| Problem::Offline(error.to_string()))?;
    Ok(Answer {
        status,
        result,
        location,
        cookies,
        body: String::from_utf8_lossy(&body).into_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_steams_own_https_addresses_are_trusted() {
        let hosts = Hosts::steam();
        for good in [
            "https://steamcommunity.com/login/settoken",
            "https://login.steampowered.com/jwt/finalizelogin",
            "https://api.steampowered.com/IAuthenticationService/PollAuthSessionStatus/v1/",
        ] {
            assert!(hosts.trusted(good), "{good}");
        }
        for bad in [
            "http://steamcommunity.com/login/settoken",
            "https://steamcommunity.com",
            "https://steamcommunity.com.evil.test/login",
            "https://steamcommunity.com:8443/login",
            "https://steamcommunity.com@evil.test/login",
            "https://evil.test/https://steamcommunity.com/",
            "https://store.steampowered.com/login/settoken",
            "//steamcommunity.com/login",
            "",
        ] {
            assert!(!hosts.trusted(bad), "{bad}");
        }
    }

    #[test]
    fn nothing_is_sent_to_other_hosts() {
        let web = Web::with_hosts(Hosts::steam());
        for url in ["https://evil.test/", "http://127.0.0.1:9/"] {
            assert!(matches!(web.get(url, "a=b"), Err(Problem::Untrusted)));
            assert!(matches!(
                web.post(url, &[("nonce", "x")]),
                Err(Problem::Untrusted)
            ));
        }
    }
}
