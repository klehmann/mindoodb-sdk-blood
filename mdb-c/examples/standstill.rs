//! Ben asks for his list all the time while his device hears of new people. Does it go on?
//! standstill URL IDENTITY_FILE PASSWORD_FILE
use anyhow::{Context, Result};
use mindoodb_core::app::App;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (identity, password) = (std::fs::read_to_string(&args[1])?, std::fs::read_to_string(&args[2])?);
    let dir = std::env::temp_dir().join(format!("mdb-standstill-{}", std::process::id()));
    let a = App::create(&dir.join("a"), "Still", "Anna/Test", "one")?;
    a.publish(&args[0], Some((&identity, password.trim())))?;
    let link = format!("https://example.com/#{}", a.invite(None, 1, None)?);
    App::ask_to_join(&dir.join("b"), &link, "Ben/Test", "two", "B")?;
    a.decide_join_request(&a.join_requests()?.pop().context("no request")?.id, true)?;
    let b = Arc::new(App::enter(&dir.join("b"), "two", None)?.context("not let in")?);
    b.create_doc("list", r#"{"title":"Milk"}"#)?;
    let asked = Arc::new(AtomicU64::new(0));
    let (asking, count) = (b.clone(), asked.clone());
    std::thread::spawn(move || {
        while asking.query("list", "{}").is_ok() {
            count.fetch_add(1, Ordering::Relaxed);
        }
    });
    let done = Arc::new(AtomicU64::new(0));
    let (syncing, rounds) = (b, done.clone());
    std::thread::spawn(move || -> Result<()> {
        for _ in 0..20 {
            a.invite(None, 1, None)?; // Something new in the directory.
            a.sync(&["list"])?;
            syncing.sync(&["list"])?;
            rounds.fetch_add(1, Ordering::Relaxed);
        }
        Ok(())
    });
    let mut last = u64::MAX;
    for _ in 0..12 {
        std::thread::sleep(Duration::from_secs(2));
        let now = asked.load(Ordering::Relaxed);
        if now == last || done.load(Ordering::Relaxed) == 20 {
            break;
        }
        last = now;
    }
    let (rounds, queries) = (done.load(Ordering::Relaxed), asked.load(Ordering::Relaxed));
    println!("{} after {rounds} of 20 syncs and {queries} queries", if rounds == 20 { "went on, done" } else { "STANDSTILL" });
    let _ = std::fs::remove_dir_all(&dir);
    std::process::exit((rounds != 20) as i32)
}
