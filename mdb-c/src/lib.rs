//! MindooDB for languages that can call C. Requests and answers are JSON, so there are five functions and no structs.
//!
//! - `mdb_call` answers at once: `{"m":"query","tenant":"/a/dir","db":"list","query":{}}` gives `{"ok":..}` or `{"error":".."}`.
//! - `mdb_start` does the same on a thread of its own and gives a number. The answer comes as the event `{"id":n,"ok":..}`.
//! - `mdb_next` waits for the next event. What was subscribed to tells `{"id":n,"changed":true}` there.
//!
//! An answer is written to the buffer of the caller. What they return is its length in the lower half. If it does not fit, the
//! upper half is a ticket and nothing is written: `mdb_take` gets it into a buffer that is large enough.
use anyhow::{bail, Context, Result};
use mindoodb_core::app::{App, Device, JoinRequest, OwnDevice};
use mdb_iroh::Reach;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::fs::File;
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

static NEXT: AtomicU32 = AtomicU32::new(1);
fn number() -> u32 {
    NEXT.fetch_add(1, Ordering::Relaxed)
}
/// A panic elsewhere must not make everything after it fail.
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

type Any = Box<dyn std::any::Any + Send>;
#[derive(Default)]
struct All {
    /// By their directory.
    tenants: Mutex<HashMap<String, Arc<App>>>,
    /// The tenant a subscription belongs to, and what ends it when it goes.
    following: Mutex<HashMap<u32, (String, Any)>>,
    waiting: Mutex<HashMap<u32, Vec<u8>>>,
    events: Mutex<VecDeque<Vec<u8>>>,
    news: Condvar,
}
static ALL: LazyLock<All> = LazyLock::new(All::default);

fn tell(event: String) {
    lock(&ALL.events).push_back(event.into_bytes());
    ALL.news.notify_one();
}
/// One of each is enough: whoever is told once looks at everything that changed so far.
fn changed(id: u32) {
    let event = json!({ "id": id, "changed": true }).to_string().into_bytes();
    let mut events = lock(&ALL.events);
    if !events.contains(&event) {
        events.push_back(event);
        ALL.news.notify_one();
    }
}

struct Ask(Value);
impl Ask {
    fn text(&self, name: &str) -> Result<&str> {
        self.0[name].as_str().with_context(|| format!("`{name}` is missing"))
    }
    fn maybe(&self, name: &str) -> Option<&str> {
        self.0[name].as_str().filter(|s| !s.is_empty())
    }
    fn json(&self, name: &str) -> String {
        self.0[name].to_string()
    }
    fn number(&self, name: &str, otherwise: usize) -> usize {
        self.0[name].as_u64().map_or(otherwise, |n| n as usize)
    }
    fn yes(&self, name: &str) -> bool {
        self.0[name].as_bool().unwrap_or(false)
    }
    fn texts(&self, name: &str) -> Vec<&str> {
        self.0[name].as_array().into_iter().flatten().filter_map(Value::as_str).collect()
    }
    fn some(&self, name: &str) -> Option<Vec<&str>> {
        self.0[name].is_array().then(|| self.texts(name))
    }
    fn dir(&self) -> Result<&Path> {
        self.text("tenant").map(Path::new)
    }
    /// A phone has a keychain for it. Here somebody has to say it.
    fn password(&self) -> Result<&str> {
        self.0["password"].as_str().context("there is no keychain here, so a password is needed")
    }
    fn open(&self) -> Result<Option<Arc<App>>> {
        Ok(lock(&ALL.tenants).get(self.text("tenant")?).cloned())
    }
    fn app(&self) -> Result<Arc<App>> {
        self.open()?.context("this tenant is not open")
    }
    /// With the lock, so that nobody opens the same one twice.
    fn keep(&self, make: impl FnOnce(&Path) -> Result<Option<App>>) -> Result<Value> {
        let mut tenants = lock(&ALL.tenants);
        let name = self.text("tenant")?;
        if tenants.contains_key(name) {
            bail!("this tenant is already open");
        }
        if let Some(app) = make(Path::new(name))? {
            tenants.insert(name.into(), Arc::new(app));
        }
        drop(tenants);
        self.state()
    }
    fn state(&self) -> Result<Value> {
        let app = self.open()?;
        let code = if app.is_some() { None } else { App::waiting(self.dir()?)? };
        let stage = match () {
            _ if app.is_some() => "open",
            _ if code.is_some() => "waiting",
            _ if App::is_in(self.dir()?) => "closed",
            _ => "new",
        };
        Ok(json!({
            "stage": stage,
            "code": code.unwrap_or_default(),
            "request": if app.is_none() { App::waiting_request(self.dir()?)? } else { None }.unwrap_or_default(),
            "label": app.as_ref().map(|a| a.label()).transpose()?.unwrap_or_default(),
            "id": app.as_ref().map(|a| a.tenant().id().to_string()).unwrap_or_default(),
            "isAdmin": app.as_ref().is_some_and(|a| a.admin().is_some()),
            "server": app.and_then(|a| a.server()).unwrap_or_default(),
        }))
    }
    fn follow(&self, make: impl FnOnce(u32) -> Result<Any>) -> Result<String> {
        let id = number();
        let source = make(id)?;
        lock(&ALL.following).insert(id, (self.text("tenant")?.into(), source));
        Ok(id.to_string())
    }
}

fn close(name: &str) {
    // Outside of the lock: what goes here may wait for its threads.
    let gone: Vec<_> = lock(&ALL.following).extract_if(|_, (tenant, _)| tenant == name).collect();
    drop(gone);
    let app = lock(&ALL.tenants).remove(name);
    drop(app);
}
fn device(d: OwnDevice) -> Value {
    json!({ "id": d.id, "label": d.label, "code": d.code })
}
/// With what the Blood package needs to go on with it.
fn draft(ask: &Ask, mut d: Value) -> Value {
    d["tenant"] = json!({ "dir": ask.0["tenant"] });
    d
}
fn request(r: JoinRequest) -> Value {
    json!({ "id": r.id, "name": r.name, "device": r.device, "code": r.code, "isProven": r.is_proven, "isOwnName": r.is_own_name, "problems": r.problems })
}

/// JSON, often as the core wrote it.
fn answer(ask: &Ask) -> Result<String> {
    let nothing = |_: ()| "{}".to_string();
    let quoted = |s: String| json!(s).to_string();
    let or_null = |s: Option<String>| s.unwrap_or_else(|| "null".into());
    let doc = || Ok::<_, anyhow::Error>((ask.app()?, ask.text("db")?, ask.text("id")?));
    Ok(match ask.text("m")? {
        // ---- the tenant
        "state" => ask.state()?.to_string(),
        "create" => ask.keep(|dir| App::create(dir, ask.text("label")?, ask.text("name")?, ask.password()?).map(Some))?.to_string(),
        "open" => ask.keep(|dir| App::open(dir, ask.password()?).map(Some))?.to_string(),
        "join" => {
            App::ask_to_join(ask.dir()?, ask.text("link")?, ask.text("name")?, ask.password()?, ask.text("device")?)?;
            ask.state()?.to_string()
        }
        "request_to_join" => {
            App::request_to_join(ask.dir()?, ask.text("name")?, ask.password()?, ask.text("device")?)?;
            ask.state()?.to_string()
        }
        "enter" => ask.keep(|dir| App::enter(dir, ask.password()?, ask.maybe("server")))?.to_string(),
        "close" => nothing(close(ask.text("tenant")?)),
        "publish" => {
            let user = ask.maybe("identity").map(|file| Ok::<_, anyhow::Error>((file, ask.text("identity_password")?))).transpose()?;
            ask.app()?.publish(ask.text("url")?, user)?;
            ask.state()?.to_string()
        }
        "invite" => quoted(ask.app()?.invite(None, ask.number("days", 7) as u32, ask.maybe("person"))?),
        "join_requests" => ask.app()?.join_requests()?.into_iter().map(request).collect::<Value>().to_string(),
        "read_request" => request(ask.app()?.read_request(ask.text("request")?)?).to_string(),
        "decide_request" => nothing(ask.app()?.decide_join_request(ask.text("id")?, ask.yes("accept"))?),
        "can_add_devices" => ask.app()?.can_add_devices()?.to_string(),
        "add_own_device" => nothing(ask.app()?.add_own_device(ask.text("request")?)?),
        "own_devices" => ask.app()?.own_devices()?.into_iter().map(device).collect::<Value>().to_string(),
        "remove_own_device" => nothing(ask.app()?.remove_own_device(ask.text("id")?)?),
        // All that administrators do, keys, guests and recovery: the core reads the request itself.
        "manage" => ask.app()?.manage(&ask.json("request"))?,
        "request_to_be_admin" => {
            let what = json!({ "do": "requestToBeAdmin", "label": ask.text("device")?, "password": ask.password()? });
            ask.app()?.manage(&what.to_string())?
        }
        "guest" => guest(ask)?,
        "change_password" => nothing(ask.app()?.change_password(ask.text("from")?, ask.text("to")?)?),
        "recover" => ask
            .keep(|dir| App::recover_with(dir, ask.password()?, ask.text("device")?, &ask.json("help"), ask.maybe("server")))?
            .to_string(),
        "databases" => ask.app()?.databases()?.into_iter().map(|d| json!({ "name": d.name, "unsent": d.unsent })).collect::<Value>().to_string(),
        "delete_database" => nothing(ask.app()?.delete_database(ask.text("name")?, ask.yes("unsent_too"))?),
        "delete_from_device" => {
            ask.app()?.delete_tenant(ask.yes("anyway"))?;
            nothing(close(ask.text("tenant")?))
        }
        "sync" => {
            let dbs = ask.texts("dbs");
            let done = match ask.maybe("with") {
                Some(device) => ask.app()?.sync_device(device, &dbs, &|_| ()),
                None => ask.app()?.sync(&dbs),
            };
            // An administrator had it deleted from this device, and nothing works with it any more.
            if done.is_err() && !App::is_in(ask.dir()?) {
                close(ask.text("tenant")?);
            }
            let s = done?;
            json!({ "received": s.received, "sent": s.sent }).to_string()
        }

        "cancel_sync" => nothing(ask.app()?.cancel_sync()),
        "start_direct" => {
            let reach = match ask.text("reach")? {
                "everywhere" => Reach::Everywhere,
                "network" => Reach::Network,
                "machine" => Reach::Machine,
                other => bail!("there is no reach `{other}`"),
            };
            nothing(mdb_iroh::start(&ask.app()?, reach, ask.text("label")?)?)
        }
        "stop_direct" => nothing(ask.app()?.stop_direct()),
        "is_direct" => ask.app()?.is_direct().to_string(),
        "devices" => {
            let one = |d: Device| json!({ "id": d.id, "name": d.name, "label": d.label, "isMine": d.is_mine, "isNearby": d.is_nearby });
            ask.app()?.devices()?.into_iter().map(one).collect::<Value>().to_string()
        }

        // ---- drafts
        "create_draft" => {
            let app = ask.app()?;
            let id = app.create_draft(ask.maybe("label"))?;
            let all: Vec<Value> = serde_json::from_str(&app.drafts()?)?;
            let new = all.into_iter().find(|d| d["id"] == *id).context("the draft is gone")?;
            draft(ask, new).to_string()
        }
        "drafts" => {
            let all: Vec<Value> = serde_json::from_str(&ask.app()?.drafts()?)?;
            all.into_iter().map(|d| draft(ask, d)).collect::<Value>().to_string()
        }
        "draft_changes" => ask.app()?.draft_changes(ask.text("draft")?, ask.maybe("name"))?,
        "draft_difference" => ask.app()?.draft_diff(ask.text("draft")?, ask.text("name")?, ask.text("id")?)?,
        "commit_draft" => {
            let done = ask.app()?.commit_draft(ask.text("draft")?, ask.maybe("name"), ask.some("ids").as_deref())?;
            serde_json::from_str::<Value>(&done)?["finished"].to_string()
        }
        "discard_draft" => nothing(ask.app()?.discard_draft(ask.text("draft")?, ask.maybe("name"), ask.some("ids").as_deref())?),

        // ---- documents
        "create_doc" => quoted(ask.app()?.create_doc(ask.text("db")?, &ask.json("fields"))?),
        "doc" => {
            let (app, db, id) = doc()?;
            or_null(match ask.maybe("after") {
                Some(change) => app.doc_after(db, id, change)?,
                None => app.doc(db, id)?,
            })
        }
        "update_doc" => doc().and_then(|(app, db, id)| app.update_doc(db, id, &ask.json("fields"))).map(nothing)?,
        "edit_doc" => doc().and_then(|(app, db, id)| app.edit_doc(db, id, &ask.json("steps"), ask.maybe("since"))).map(nothing)?,
        "text" => doc().and_then(|(app, db, id)| app.text(db, id, &ask.json("field"))).map(or_null)?,
        "delete_doc" => doc().and_then(|(app, db, id)| app.delete_doc(db, id)).map(nothing)?,
        "undelete_doc" => doc().and_then(|(app, db, id)| app.undelete_doc(db, id)).map(nothing)?,
        "history" => {
            let (app, db, id) = doc()?;
            app.history(db, id, ask.number("from", 0), ask.number("limit", 50))?
        }
        "restore_doc" => doc().and_then(|(app, db, id)| app.restore_doc(db, id, ask.text("change")?)).map(nothing)?,

        // Readers, copies and conflicts: the core reads the request itself.
        "documents" => {
            let mut what = ask.0["request"].clone();
            if let Some(other) = ask.maybe("other") {
                let to = lock(&ALL.tenants).get(other).cloned().context("the tenant to copy to is not open")?;
                what["tenant"] = json!(to.tenant().id());
            }
            ask.app()?.documents(ask.text("db")?, &what.to_string())?
        }
        "changed_documents" => ask.app()?.changes_since(ask.text("db")?, ask.maybe("since"), ask.number("limit", 200).max(1))?,

        // ---- finding them
        "query" => ask.app()?.query(ask.text("db")?, &ask.json("query"))?,
        "view" => ask.app()?.view(ask.text("db")?, &ask.json("design"), &ask.json("page"))?,
        "aggregate" => ask.app()?.aggregate(ask.text("db")?, &ask.json("query"))?,
        "enable_queries" => nothing(ask.app()?.set_fields(ask.text("db")?, &json!({ "include": ask.0["fields"] }).to_string())?),
        "enable_search" => {
            // As the other SDKs: without files, for only this device.
            let search = json!({ "include": ask.0["fields"], "vectors": ask.0["vectors"], "attachments": false, "enabled": false });
            nothing(ask.app()?.set_search(ask.text("db")?, &search.to_string())?)
        }
        "search" => ask.app()?.search(ask.text("db")?, ask.text("words")?, ask.number("limit", 50))?,

        // ---- files, always by a path: they may be large
        "files" => doc().and_then(|(app, db, id)| app.files(db, id))?,
        "add_file" => {
            let (app, db, id) = doc()?;
            let from = File::open(ask.text("path")?).with_context(|| format!("cannot read {}", ask.text("path").unwrap_or_default()))?;
            quoted(app.attach(db, id, ask.text("file_name")?, ask.text("mime_type")?, io::BufReader::new(from))?)
        }
        "save_file" => {
            let (app, db, id) = doc()?;
            save(app, db, id, ask.text("file")?, Path::new(ask.text("path")?)).map(nothing)?
        }
        "remove_file" => doc().and_then(|(app, db, id)| app.remove_file(db, id, ask.text("file")?)).map(nothing)?,

        // ---- events
        "watch" => {
            let (app, db) = (ask.app()?, ask.text("db")?);
            ask.follow(|id| Ok(Box::new(app.watch(db, move || changed(id))?)))?
        }
        "follow_server" => {
            let app = ask.app()?;
            ask.follow(|id| Ok(Box::new(app.follow_server(move || changed(id))?)))?
        }
        "stop" => {
            let gone = lock(&ALL.following).remove(&(ask.number("id", 0) as u32));
            drop(gone);
            nothing(())
        }
        "panic" => panic!("asked for"),
        other => bail!("there is no `{other}`"),
    })
}
/// A guest whose PIN is wrong, or whose link does not work any more.
#[derive(Debug)]
struct Refused(Value);
impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "{}", self.0["message"])
    }
}
impl std::error::Error for Refused {}
fn guest(ask: &Ask) -> Result<String> {
    let done: Value = serde_json::from_str(&App::guest(&ask.json("request"))?)?;
    match done.get("refused") {
        Some(r) => Err(Refused(r.clone()).into()),
        None => Ok(done.to_string()),
    }
}
/// The path is only there when all of it is.
fn save(app: Arc<App>, db: &str, id: &str, file: &str, path: &Path) -> Result<()> {
    const PIECE: u64 = 1 << 20;
    let from = app.open_file(db, id, file)?;
    let mut name = path.file_name().context("the path names no file")?.to_os_string();
    name.push(".part");
    let part = path.with_file_name(name);
    let write = || -> Result<()> {
        let mut to = File::create(&part)?;
        let mut at = 0;
        while at < from.size() {
            let piece = from.read(at, PIECE)?;
            if piece.is_empty() {
                bail!("the file ends too early");
            }
            io::Write::write_all(&mut to, &piece)?;
            at += piece.len() as u64;
        }
        std::fs::rename(&part, path)?;
        Ok(())
    };
    write().inspect_err(|_| drop(std::fs::remove_file(&part))).with_context(|| format!("cannot write {}", path.display()))
}

/// `"ok":..` or `"error":".."`
fn respond(request: &[u8]) -> String {
    let work = || -> Result<String> { answer(&Ask(serde_json::from_slice(request).context("the request is not JSON")?)) };
    let nothing = |r: &[u8]| serde_json::from_slice::<Value>(r).is_ok_and(|v| v["done"] == true);
    let why = match catch_unwind(AssertUnwindSafe(work)) {
        Ok(Ok(_)) if nothing(request) => return "\"ok\":{}".into(),
        Ok(Ok(v)) => return format!("\"ok\":{v}"),
        Ok(Err(e)) if e.is::<Refused>() => {
            let r = &e.downcast_ref::<Refused>().expect("just looked").0;
            return format!("\"error\":{},\"refused\":{r}", r["message"]);
        }
        Ok(Err(e)) => format!("{e:#}"),
        Err(p) => {
            let why = p.downcast_ref::<&str>().map(|s| s.to_string()).or_else(|| p.downcast_ref::<String>().cloned());
            format!("a mistake in MindooDB: {}", why.unwrap_or_default())
        }
    };
    format!("\"error\":{}", json!(why))
}

/// # Safety
/// `out` is good for `room` bytes, or `room` is 0.
unsafe fn hand_over(text: Vec<u8>, out: *mut u8, room: usize) -> u64 {
    let size = text.len() as u64;
    if text.len() <= room {
        if !text.is_empty() {
            std::ptr::copy_nonoverlapping(text.as_ptr(), out, text.len());
        }
        return size;
    }
    let ticket = number();
    lock(&ALL.waiting).insert(ticket, text);
    (ticket as u64) << 32 | size
}
unsafe fn bytes<'a>(at: *const u8, len: usize) -> &'a [u8] {
    if at.is_null() || len == 0 { &[] } else { std::slice::from_raw_parts(at, len) }
}

/// # Safety
/// Both pointers are good for as many bytes as is said.
#[no_mangle]
pub unsafe extern "C" fn mdb_call(request: *const u8, len: usize, out: *mut u8, room: usize) -> u64 {
    hand_over(format!("{{{}}}", respond(bytes(request, len))).into_bytes(), out, room)
}

/// # Safety
/// As for `mdb_call`.
#[no_mangle]
pub unsafe extern "C" fn mdb_take(ticket: u32, out: *mut u8, room: usize) -> u64 {
    let Some(text) = lock(&ALL.waiting).remove(&ticket) else { return 0 };
    hand_over(text, out, room)
}

/// # Safety
/// The pointer is good for `len` bytes.
#[no_mangle]
pub unsafe extern "C" fn mdb_start(request: *const u8, len: usize) -> u32 {
    let (id, request) = (number(), bytes(request, len).to_vec());
    let work = move || tell(format!("{{\"id\":{id},{}}}", respond(&request)));
    if let Err(e) = std::thread::Builder::new().name("mindoodb".into()).spawn(work) {
        tell(json!({ "id": id, "error": format!("no thread: {e}") }).to_string());
    }
    id
}

/// 0 if nothing came in `wait_ms`.
///
/// # Safety
/// As for `mdb_call`.
#[no_mangle]
pub unsafe extern "C" fn mdb_next(wait_ms: u32, out: *mut u8, room: usize) -> u64 {
    let end = Instant::now() + Duration::from_millis(wait_ms.into());
    let mut events = lock(&ALL.events);
    loop {
        if let Some(event) = events.pop_front() {
            drop(events);
            return hand_over(event, out, room);
        }
        let left = end.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return 0;
        }
        events = ALL.news.wait_timeout(events, left).unwrap_or_else(|e| e.into_inner()).0;
    }
}

/// Of this interface. A caller made for another one should stop.
#[no_mangle]
pub extern "C" fn mdb_abi() -> u32 {
    3
}
