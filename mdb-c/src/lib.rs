//! MindooDB for languages that can call C. Requests and answers are JSON, so there are five functions and no structs.
//!
//! - `mdb_call` answers at once: `{"m":"query","tenant":"/a/dir","db":"list","query":{}}` gives `{"ok":..}` or `{"error":".."}`.
//! - `mdb_start` does the same on a thread of its own and gives a number. The answer comes as the event `{"id":n,"ok":..}`.
//! - `mdb_next` waits for the next event. What was subscribed to tells `{"id":n,"changed":true}` there.
//!
//! An answer is written to the buffer of the caller. What they return is its length in the lower half. If it does not fit, the
//! upper half is a ticket and nothing is written: `mdb_take` gets it into a buffer that is large enough.
use anyhow::{bail, Context, Result};
use mindoodb_core::app::{App, JoinRequest, OwnDevice};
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
            "admin": app.as_ref().is_some_and(|a| a.admin().is_some()),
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
fn request(r: JoinRequest) -> Value {
    json!({ "id": r.id, "name": r.name, "device": r.device, "code": r.code, "proven": r.is_proven, "own_name": r.is_own_name, "problems": r.problems })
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
        "invite" => quoted(ask.app()?.invite(None, 7, ask.maybe("person"))?),
        "join_requests" => ask.app()?.join_requests()?.into_iter().map(request).collect::<Value>().to_string(),
        "read_request" => request(ask.app()?.read_request(ask.text("request")?)?).to_string(),
        "decide" => nothing(ask.app()?.decide_join_request(ask.text("id")?, ask.0["accept"].as_bool().unwrap_or(false))?),
        "can_add_devices" => ask.app()?.can_add_devices()?.to_string(),
        "add_own_device" => nothing(ask.app()?.add_own_device(ask.text("request")?)?),
        "own_devices" => {
            let one = |d: OwnDevice| json!({ "id": d.id, "label": d.label, "code": d.code });
            ask.app()?.own_devices()?.into_iter().map(one).collect::<Value>().to_string()
        }
        "remove_own_device" => nothing(ask.app()?.remove_own_device(ask.text("id")?)?),
        "admin_key" => {
            let k = json!(ask.app()?.admin_key()?);
            json!({ "access": k["access"], "until": k["until"].as_i64().unwrap_or(0), "devices": k["devices"] }).to_string()
        }
        "share_admin_key" => json!(ask.app()?.share_admin_key()?).to_string(),
        "ask_for_admin_key" => nothing(ask.app()?.ask_for_admin_key(ask.text("reason")?)?),
        "open_admin_key" => nothing(ask.app()?.open_admin_key(ask.text("code")?)?),
        "lock_admin_key" => nothing(ask.app()?.lock_admin_key()),
        "admin_key_requests" => {
            let one = |r: Value| json!({ "id": r["id"], "device": r["device"], "reason": r["reason"] });
            ask.app()?.admin_key_requests()?.into_iter().map(|r| one(json!(r))).collect::<Value>().to_string()
        }
        "answer_admin_key" => nothing(ask.app()?.answer_admin_key_request(ask.text("id")?, ask.0["allow"].as_bool().unwrap_or(false))?),
        "set_recovery_contacts" => {
            let names: Vec<&str> = ask.0["names"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
            nothing(ask.app()?.set_recovery_contacts(&names)?)
        }
        "remove_recovery_contacts" => nothing(ask.app()?.remove_recovery_contacts()?),
        "people_to_help" => json!(ask.app()?.people_to_help()?).to_string(),
        "help_to_recover" => json!(ask.app()?.help_to_recover(ask.text("name")?)?).to_string(),
        "create_recovery_sheet" => quoted(ask.app()?.create_recovery_sheet(ask.text("sheet_password")?)?),
        "remove_recovery_sheets" => nothing(ask.app()?.remove_recovery_sheets()?),
        "recovery_protection" => {
            let p = ask.app()?.recovery_protection()?;
            json!({ "devices": p.devices, "contacts": p.has_contacts, "sheet": p.has_sheet, "protected": p.is_protected }).to_string()
        }
        "recover" => ask
            .keep(|dir| App::recover_with(dir, ask.password()?, ask.text("device")?, &ask.json("help"), ask.maybe("server")))?
            .to_string(),
        "databases" => ask.app()?.databases()?.into_iter().map(|d| json!({ "name": d.name, "unsent": d.unsent })).collect::<Value>().to_string(),
        "delete_database" => nothing(ask.app()?.delete_database(ask.text("name")?, ask.0["unsent_too"].as_bool().unwrap_or(false))?),
        "delete_from_device" => {
            ask.app()?.delete_tenant(ask.0["anyway"].as_bool().unwrap_or(false))?;
            nothing(close(ask.text("tenant")?))
        }
        "sync" => {
            let dbs: Vec<&str> = ask.0["dbs"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
            let done = ask.app()?.sync(&dbs);
            // An administrator had it deleted from this device, and nothing works with it any more.
            if done.is_err() && !App::is_in(ask.dir()?) {
                close(ask.text("tenant")?);
            }
            let s = done?;
            json!({ "received": s.received, "sent": s.sent }).to_string()
        }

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

        // ---- finding them
        "query" => ask.app()?.query(ask.text("db")?, &ask.json("query"))?,
        "view" => ask.app()?.view(ask.text("db")?, &ask.json("design"), &ask.json("page"))?,
        "enable_fields" => nothing(ask.app()?.set_fields(ask.text("db")?, &ask.json("config"))?),
        "enable_search" => nothing(ask.app()?.set_search(ask.text("db")?, &ask.json("config"))?),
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
    let why = match catch_unwind(AssertUnwindSafe(work)) {
        Ok(Ok(v)) => return format!("\"ok\":{v}"),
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
    2
}
