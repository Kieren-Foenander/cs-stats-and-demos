#!/usr/bin/env python3
"""A stand-in for Steam, to try signing in and fetching without an account.

    python3 tests/fake_steam.py [scenario] [demo.dem.bz2]
    cargo run -p omarcs --features fake-steam -- serve --port 32010

with OMARCS_FAKE_STEAM=http://127.0.0.1:32011, http_proxy set to the same
address so Demo downloads come here too, no_proxy=127.0.0.1, and the XDG_*
folders pointed somewhere else. Scenarios: ok, nobody (never approved),
approve (scanned, never approved), denied, ended, toomany, changed, down, empty.
A different one can be chosen while running: GET /scenario/NAME.
"""

import base64
import datetime
import http.server
import json
import sys
import time
import urllib.parse

ID = "76561198000000001"
scenario = sys.argv[1] if len(sys.argv) > 1 else "ok"
demo = sys.argv[2] if len(sys.argv) > 2 else None
began = 0.0


def token(days):
    claims = {"sub": ID, "exp": int(time.time() + days * 86400)}
    return "e30." + base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=") + ".c2ln"


def row(name, hours, link):
    played = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=hours)
    link = f'<tr><td><a href="http://replay1.valve.net/730/{link}.dem.bz2">Download Replay</a></td></tr>' if link else ""
    return f"""<tr><td class="val_left"><table class="csgo_scoreboard_inner_left"><tr><td>
        {name} </td></tr><tr><td> {played:%Y-%m-%d %H:%M:%S} GMT </td></tr>{link}</table></td>
        <td><table class="csgo_scoreboard_inner_right"><tr><td>players</td></tr></table></td></tr>"""


def history(query):
    rows = ""
    if scenario != "empty":
        rows = {
            "matchhistorypremier": row("Premier Ancient", 1, "9000000000000000003_1") + row("Premier Dust II", 50, "9000000000000000002_1"),
            "matchhistorycompetitivepermap": row("Competitive Mirage", 90, "9000000000000000001_1") + row("Competitive Nuke", 900, None),
            "matchhistorywingman": row("Wingman Overpass", 30, "9000000000000000004_1"),
        }.get(query["tab"][0], "")
    return f"""<script>g_sessionID = "abcdef0123456789abcdef01"; g_steamID = "{ID}";</script>
        <div id="personaldata_elements_container"><table class="generic_kv_table csgo_scoreboard_root">{rows}</table></div>"""


class Steam(http.server.BaseHTTPRequestHandler):
    def reply(self, body, status=200, **headers):
        body = json.dumps(body).encode() if isinstance(body, dict) else body.encode()
        self.send_response(status)
        for name, value in headers.items():
            self.send_header(name.replace("_", "-"), value)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_CONNECT(self):
        self.send_response(200)
        self.end_headers()
        self.close_connection = False

    def do_POST(self):
        global began
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        waited = time.time() - began
        if "BeginAuthSession" in self.path:
            began = time.time()
            self.reply({"response": {"client_id": "1", "request_id": "cQ==", "challenge_url": "https://s.team/q/1/1234567890123456789", "interval": 1}}, x_eresult="1")
        elif "PollAuthSession" in self.path:
            if scenario == "denied" and waited > 3:
                self.reply({"response": {}}, x_eresult="15")
            elif waited > 8 and scenario not in ("nobody", "approve"):
                self.reply({"response": {"refresh_token": token(200), "account_name": "someone", "had_remote_interaction": True}}, x_eresult="1")
            else:
                self.reply({"response": {"had_remote_interaction": waited > 4 and scenario != "nobody"}}, x_eresult="1")
        elif "finalizelogin" in self.path:
            time.sleep(1)
            address = f"http://{self.headers['Host']}/community/login/settoken"
            self.reply({"error": 26} if scenario == "ended" else {"steamID": ID, "transfer_info": [{"url": address, "params": {"nonce": "n", "auth": "a"}}]})
        else:
            self.reply({"result": 1}, Set_Cookie=f"steamLoginSecure={ID}%7C%7C{token(1)}; Path=/")

    def do_GET(self):
        global scenario
        address = urllib.parse.urlparse(self.path)
        if address.path.startswith("/scenario/"):
            scenario = address.path.rsplit("/", 1)[1]
            self.reply(scenario)
        elif address.path.startswith("/730/"):
            self.send_demo(address.path)
        elif scenario == "ended":
            self.reply("", 302, Location="/login/home/")
        elif scenario in ("toomany", "down"):
            self.reply("", 429 if scenario == "toomany" else 503)
        else:
            self.reply("<html>a new design</html>" if scenario == "changed" else history(urllib.parse.parse_qs(address.query)))

    def send_demo(self, path):
        if not demo or "0001_1" in path:
            return self.reply("", 404)
        with open(demo, "rb") as source:
            contents = source.read() if "0003_1" in path else b"BZh9 this is not a demo"
        self.send_response(200)
        self.send_header("Content-Length", str(len(contents)))
        self.end_headers()
        for start in range(0, len(contents), 1 << 20):
            self.wfile.write(contents[start:start + (1 << 20)])
            time.sleep(0.03)

    def log_message(self, *_):
        print(f"{self.command} {self.path.split('?')[0]}", flush=True)


Steam.protocol_version = "HTTP/1.1"
http.server.ThreadingHTTPServer(("127.0.0.1", 32011), Steam).serve_forever()
