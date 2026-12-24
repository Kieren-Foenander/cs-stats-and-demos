//! Makes the video: a browser without a window draws the frames and mixes the
//! sound, this collects them and hands them to FFmpeg.

use std::fs;
use std::io::Write;
use std::net::{Ipv4Addr, TcpListener};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow, bail};
use serde_json::{Value, json};

use super::cut::{Cut, Reel, cut};
use super::library::{self, Status};
use super::script::Script;
use super::set::Set;
use crate::loaded::LoadedMatch;
use crate::{config, serve};

/// The longest a page may go without sending anything.
const PATIENCE: Duration = Duration::from_secs(240);
const BROWSERS: [&str; 6] = [
    "chromium",
    "google-chrome-stable",
    "google-chrome",
    "brave",
    "chromium-browser",
    "microsoft-edge-stable",
];

/// What to make of a reel.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Job {
    /// The whole video; a draft is smaller and rougher, and takes far less time.
    Video { draft: bool },
    /// One picture with `each` stills of some shots, or of all if none are named.
    Stills { shots: Vec<usize>, each: usize },
}

enum News {
    Frame(usize),
    Said(String),
    Done,
    Failed(String),
}

/// The receiving end of a page that draws a movie.
pub struct Studio {
    reel: Value,
    music: Vec<PathBuf>,
    folder: PathBuf,
    frames: Mutex<Option<ChildStdin>>,
    news: Mutex<Sender<News>>,
}

impl Studio {
    pub fn reel(&self) -> Value {
        self.reel.clone()
    }

    pub fn music(&self, number: &str) -> Option<&Path> {
        Some(self.music.get(number.parse::<usize>().ok()?)?)
    }

    fn tell(&self, news: News) {
        let _ = self
            .news
            .lock()
            .unwrap_or_else(|lock| lock.into_inner())
            .send(news);
    }

    /// Something the page sends: `frame/<number>`, `sound`, `sheet`, `poster`,
    /// `step`, `done` or `failed`.
    pub fn take(&self, what: &[&str], body: &[u8]) -> Result<Value> {
        let text = || String::from_utf8_lossy(body).into_owned();
        match what {
            ["frame", number] => {
                let mut frames = self.frames.lock().unwrap_or_else(|lock| lock.into_inner());
                let pipe = frames.as_mut().context("no video is being made")?;
                if let Err(problem) = pipe.write_all(body) {
                    self.tell(News::Failed(format!("FFmpeg stopped: {problem}")));
                    bail!("FFmpeg stopped");
                }
                self.tell(News::Frame(number.parse()?));
            }
            ["sound"] => fs::write(self.folder.join("sound.wav"), body)?,
            ["sheet"] => fs::write(self.folder.join("sheet.jpg"), body)?,
            ["poster"] => fs::write(self.folder.join("poster.jpg"), body)?,
            ["step"] => self.tell(News::Said(text())),
            ["done"] => self.tell(News::Done),
            ["failed"] => self.tell(News::Failed(text())),
            _ => bail!("the studio does not take that"),
        }
        Ok(json!({}))
    }
}

/// Puts a script on film without drawing it yet.
pub fn plan(script: &Script, loaded: &LoadedMatch) -> Result<Cut> {
    let mut set = Set::new(&loaded.facts, loaded.player, loaded.mesh.as_ref());
    set.hero = set.player(&script.hero)?;
    cut(&set, script)
}

/// Runs a job for a stored movie and keeps its status up to date. Returns the
/// file it made.
pub fn make(id: &str, job: Job, loaded: Option<&LoadedMatch>) -> Result<PathBuf> {
    let script = library::open(id)?;
    let mut status = Status {
        state: "making".into(),
        step: "Reading the match".into(),
        draft: job == Job::Video { draft: true },
        process: Some(std::process::id()),
        ..library::status(id)
    };
    status.progress = 0.0;
    status.message.clear();
    let quiet = matches!(job, Job::Stills { .. });
    let report = |status: &Status| {
        if !quiet {
            let _ = library::set_status(id, status);
        }
    };
    report(&status);
    let result = (|| {
        let own;
        let loaded = match loaded {
            Some(loaded) => loaded,
            None => {
                own = LoadedMatch::open(&script.match_id)?;
                &own
            }
        };
        let mut cut = plan(&script, loaded)?;
        if job == (Job::Video { draft: true }) {
            let [width, height] = cut.reel.size;
            cut.reel.size = [(width / 2) & !1, (height / 2) & !1];
            cut.reel.fps = cut.reel.fps.min(30);
        }
        status.seconds = cut.reel.seconds;
        // One at a time: two would share the graphics card and both take longer.
        let _turn = match job {
            Job::Stills { .. } => None,
            Job::Video { .. } => Some(turn(|| {
                status.step = "Waiting for another movie".into();
                report(&status);
            })?),
        };
        draw(
            &cut.reel,
            &job,
            &library::folder(id)?,
            &mut |step, progress| {
                step.clone_into(&mut status.step);
                status.progress = progress;
                report(&status);
            },
        )
    })();
    match &result {
        Ok(file) => {
            status.state = "ready".into();
            status.progress = 1.0;
            status.video = Some(file.clone());
        }
        Err(problem) => {
            status.state = "failed".into();
            status.message = format!("{problem:#}");
        }
    }
    status.process = None;
    status.step.clear();
    report(&status);
    result
}

/// Waits until no other movie is being made; the lock goes with the file.
fn turn(mut wait: impl FnMut()) -> Result<fs::File> {
    let lock = fs::File::create(library::root().join(".lock"))?;
    if lock.try_lock().is_err() {
        wait();
        lock.lock()?;
    }
    Ok(lock)
}

/// Ends whatever it holds, also when something goes wrong half way.
struct Ends(Child);

impl Drop for Ends {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// A folder that is gone when it is no longer needed.
struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        // A browser that was told to stop may still be writing its last files.
        for _ in 0..20 {
            if fs::remove_dir_all(&self.0).is_ok() || !self.0.exists() {
                return;
            }
            thread::sleep(Duration::from_millis(100));
        }
    }
}

fn draw(reel: &Reel, job: &Job, home: &Path, report: &mut dyn FnMut(&str, f32)) -> Result<PathBuf> {
    tidy(home);
    let scratch = Scratch(home.join(format!("work-{}", std::process::id())));
    fs::create_dir_all(&scratch.0)?;
    let silent = scratch.0.join("silent.mp4");
    let assets = serve::asset_root();
    if matches!(job, Job::Video { .. })
        && !assets
            .join(format!("sounds/air/{}.ogg", reel.map))
            .is_file()
    {
        // Without what the place itself sounds like it is only a bit too quiet.
        let _ = serve::tool(&serve::web_root(), &assets, "air.mjs", &[&reel.map]);
    }
    let mut encoder = match job {
        Job::Stills { .. } => None,
        Job::Video { .. } => Some(encode(reel, &silent, &scratch.0.join("ffmpeg.log"))?),
    };
    let (sender, news) = mpsc::channel();
    let (only, each) = match job {
        Job::Stills { shots, each } => (shots.clone(), (*each).max(1)),
        Job::Video { .. } => (Vec::new(), 1),
    };
    let studio = Arc::new(Studio {
        reel: json!({ "reel": reel, "only": only, "each": each, "job": match job {
            Job::Stills { .. } => "stills",
            Job::Video { draft: true } => "draft",
            Job::Video { draft: false } => "video",
        }}),
        music: reel
            .music
            .as_ref()
            .map_or_else(Vec::new, |music| music.files.clone()),
        folder: scratch.0.clone(),
        frames: Mutex::new(encoder.as_mut().and_then(|encoder| encoder.0.stdin.take())),
        news: Mutex::new(sender),
    });
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let port = listener.local_addr()?.port();
    let site = Arc::clone(&studio);
    thread::spawn(move || serve::listen(&listener, serve::web_root(), Some(site)));
    let mut browser = Ends(browse(
        &format!("http://localhost:{port}/#/studio"),
        &scratch.0,
        reel.size,
    )?);
    report("Loading the map", 0.0);
    follow(&news, &mut browser.0, reel, report)?;
    drop(browser);
    // Closing the pipe tells FFmpeg that this was all.
    studio
        .frames
        .lock()
        .unwrap_or_else(|lock| lock.into_inner())
        .take();
    if let Job::Stills { .. } = job {
        let sheet = home.join("sheet.jpg");
        fs::rename(scratch.0.join("sheet.jpg"), &sheet).context("no stills were made")?;
        return Ok(sheet);
    }
    report("Finishing the video", 0.99);
    let mut encoder = encoder.context("no video was made")?;
    if !encoder.0.wait()?.success() {
        bail!(
            "FFmpeg failed: {}",
            last_words(&scratch.0.join("ffmpeg.log"))
        );
    }
    let movie = scratch.0.join("movie.mp4");
    join(&silent, &scratch.0.join("sound.wav"), &movie)?;
    let _ = fs::rename(scratch.0.join("poster.jpg"), home.join("poster.jpg"));
    let kept = home.join("movie.mp4");
    fs::rename(&movie, &kept)?;
    if *job == (Job::Video { draft: true }) {
        return Ok(kept);
    }
    Ok(publish(&kept, reel).unwrap_or(kept))
}

/// Waits for the page, passing on how far it is.
fn follow(
    news: &Receiver<News>,
    browser: &mut Child,
    reel: &Reel,
    report: &mut dyn FnMut(&str, f32),
) -> Result<()> {
    let count = (reel.seconds * reel.fps as f32).max(1.0);
    let mut told = Instant::now();
    let mut heard = Instant::now();
    loop {
        match news.recv_timeout(Duration::from_secs(1)) {
            Ok(News::Done) => return Ok(()),
            Ok(News::Failed(why)) => bail!("{why}"),
            Ok(News::Said(step)) => {
                heard = Instant::now();
                report(&step, 0.0);
            }
            Ok(News::Frame(number)) => {
                heard = Instant::now();
                if told.elapsed() > Duration::from_millis(500) {
                    told = Instant::now();
                    report("Filming", (number as f32 / count).min(0.98));
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                if let Some(status) = browser.try_wait()? {
                    bail!("the browser that draws the movie closed itself ({status})");
                }
                if heard.elapsed() > PATIENCE {
                    bail!("the browser that draws the movie got stuck");
                }
            }
            Err(RecvTimeoutError::Disconnected) => return Err(anyhow!("the studio closed")),
        }
    }
}

fn find(names: &[&str]) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    names
        .iter()
        .flat_map(|name| std::env::split_paths(&path).map(move |folder| folder.join(name)))
        .find(|file| file.is_file())
}

fn browse(address: &str, scratch: &Path, [width, height]: [u32; 2]) -> Result<Child> {
    let browser = std::env::var_os("OMARCS_BROWSER")
        .map(PathBuf::from)
        .or_else(|| find(&BROWSERS))
        .context("making movies needs Chromium or Chrome")?;
    let log = fs::File::create(scratch.join("browser.log"))?;
    let mut command = Command::new(browser);
    ends_with_us(&mut command);
    command
        .args([
            "--headless=new",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-extensions",
            "--disable-background-timer-throttling",
            "--disable-renderer-backgrounding",
            "--autoplay-policy=no-user-gesture-required",
            "--enable-gpu",
            "--use-angle=gl-egl",
            "--ignore-gpu-blocklist",
            "--force-device-scale-factor=1",
            "--mute-audio",
        ])
        .arg(format!("--window-size={width},{height}"))
        .arg(format!(
            "--user-data-dir={}",
            scratch.join("profile").display()
        ))
        .arg(address)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(log)
        .spawn()
        .context("could not start the browser that draws the movie")
}

/// Has a program end when this one does, however that happens. A browser left
/// behind would go on holding the graphics card's memory.
#[cfg(target_os = "linux")]
fn ends_with_us(command: &mut Command) {
    use std::ffi::{c_int, c_ulong};
    use std::os::unix::process::CommandExt;
    const PR_SET_PDEATHSIG: c_int = 1;
    const SIGTERM: c_ulong = 15;
    unsafe extern "C" {
        fn prctl(option: c_int, ...) -> c_int;
    }
    // SAFETY: a single system call, which is allowed between fork and exec.
    unsafe {
        command.pre_exec(|| {
            prctl(PR_SET_PDEATHSIG, SIGTERM);
            Ok(())
        });
    }
}

#[cfg(not(target_os = "linux"))]
fn ends_with_us(_: &mut Command) {}

/// Removes what was left behind by programs that did not get to tidy up.
fn tidy(home: &Path) {
    for entry in fs::read_dir(home).into_iter().flatten().flatten() {
        let name = entry.file_name();
        let process = name
            .to_str()
            .and_then(|name| name.strip_prefix("work-"))
            .and_then(|process| process.parse().ok());
        if process.is_some_and(|process| !library::running(process)) {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

fn ffmpeg() -> Command {
    let mut command = Command::new("ffmpeg");
    command.args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y"]);
    command
}

fn encode(reel: &Reel, target: &Path, log: &Path) -> Result<Ends> {
    ffmpeg()
        .args(["-f", "rawvideo", "-pix_fmt", "rgba"])
        .arg("-video_size")
        .arg(format!("{}x{}", reel.size[0], reel.size[1]))
        .arg("-framerate")
        .arg(reel.fps.to_string())
        .args(["-i", "pipe:0", "-vf"])
        // The graphics card starts at the bottom.
        .arg("vflip,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p")
        // Not on the graphics card, which needs its memory for the map.
        .args(["-c:v", "libx264", "-preset", "medium", "-crf", "17"])
        .args(["-profile:v", "high"])
        .args([
            "-color_primaries",
            "bt709",
            "-color_trc",
            "bt709",
            "-colorspace",
            "bt709",
            "-color_range",
            "tv",
        ])
        .arg(target)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(fs::File::create(log)?)
        .spawn()
        .map(Ends)
        .context("making movies needs FFmpeg")
}

fn join(silent: &Path, sound: &Path, target: &Path) -> Result<()> {
    let mut command = ffmpeg();
    command.arg("-i").arg(silent);
    if sound.is_file() {
        command.arg("-i").arg(sound);
        command.args(["-c:a", "aac", "-b:a", "320k", "-shortest"]);
    }
    let output = command
        .args(["-c:v", "copy", "-movflags", "+faststart"])
        .arg(target)
        .stdin(Stdio::null())
        .output()?;
    if !output.status.success() {
        bail!(
            "FFmpeg could not add the sound: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
    }
    Ok(())
}

fn last_words(log: &Path) -> String {
    let text = fs::read_to_string(log).unwrap_or_default();
    text.lines()
        .rfind(|line| !line.trim().is_empty())
        .unwrap_or("it did not say why")
        .to_owned()
}

/// Puts the finished movie where people look for videos. It takes no extra
/// space where both are on one disk.
fn publish(kept: &Path, reel: &Reel) -> Result<PathBuf> {
    let folder = config::home_dir().join("Videos/omarCS");
    fs::create_dir_all(&folder)?;
    let target = folder.join(format!("{}.mp4", reel.id));
    if target.exists() {
        fs::remove_file(&target)?;
    }
    if fs::hard_link(kept, &target).is_err() {
        fs::copy(kept, &target)?;
    }
    Ok(target)
}

/// Starts making a movie in a program of its own, which goes on if this one ends.
pub fn start(id: &str, draft: bool) -> Result<()> {
    let folder = library::folder(id)?;
    if library::status(id).state == "making" {
        bail!("that movie is being made already");
    }
    let mut command = Command::new(std::env::current_exe()?);
    command.args(["movie", "render", id]);
    if draft {
        command.arg("--draft");
    }
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    let mut child = command
        .env("OMARCS_WEB_ROOT", serve::web_root())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(fs::File::create(folder.join("render.log"))?)
        .spawn()?;
    library::set_status(
        id,
        &Status {
            state: "making".into(),
            step: "Starting".into(),
            draft,
            process: Some(child.id()),
            ..library::status(id)
        },
    )?;
    thread::spawn(move || child.wait());
    Ok(())
}
