//! Two devices change the same document while they are apart. What is left after both have synced?
//! merge URL IDENTITY_FILE PASSWORD_FILE
use anyhow::{Context, Result};
use mindoodb_core::app::App;
use serde_json::{json, Value};
use std::time::Duration;

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (identity, password) = (std::fs::read_to_string(&args[1])?, std::fs::read_to_string(&args[2])?);
    let dir = std::env::temp_dir().join(format!("mdb-merge-{}", std::process::id()));
    let (a_dir, b_dir) = (dir.join("a"), dir.join("b"));
    let a = App::create(&a_dir, "Merge", "Anna/Test", "one")?;
    a.publish(&args[0], Some((&identity, password.trim())))?;
    let link = format!("https://example.com/#{}", a.invite(None, 1, None)?);
    App::ask_to_join(&b_dir, &link, "Ben/Test", "two", "B")?;
    let request = a.join_requests()?.pop().context("no request")?;
    a.decide_join_request(&request.id, true)?;
    let b = loop {
        if let Some(b) = App::enter(&b_dir, "two", None)? {
            break b;
        }
        std::thread::sleep(Duration::from_secs(1));
    };
    let long = "The quick brown fox jumps over the lazy dog. ".repeat(30);
    let start = json!({ "address": { "city": "Bonn", "zip": "53111" }, "tags": ["red"], "short": "one two three", "long": long });
    let cases: [(&str, &str, Value, Value); 4] = [
        ("a) nested object", "address", json!({ "address": { "city": "Cologne", "zip": "53111" } }), json!({ "address": { "city": "Bonn", "zip": "50667" } })),
        ("b) list", "tags", json!({ "tags": ["red", "green"] }), json!({ "tags": ["red", "blue"] })),
        ("c) short text", "short", json!({ "short": "ONE two three" }), json!({ "short": "one two THREE" })),
        ("d) long text", "long", json!({ "long": long.replacen("The", "THE", 1) }), json!({ "long": format!("{long}END") })),
    ];
    let steps: [(Value, Value); 4] = [
        (json!([{ "do": "set", "field": ["address", "city"], "value": "Cologne" }]), json!([{ "do": "set", "field": ["address", "zip"], "value": "50667" }])),
        (json!([{ "do": "insert", "field": "tags", "values": ["green"] }]), json!([{ "do": "insert", "field": "tags", "values": ["blue"] }])),
        (json!([{ "do": "write", "field": "short", "text": "ONE two three" }]), json!([{ "do": "write", "field": "short", "text": "one two THREE" }])),
        (json!([{ "do": "write", "field": "long", "text": long.replacen("The", "THE", 1) }]), json!([{ "do": "write", "field": "long", "text": format!("{long}END") }])),
    ];
    for how in ["update_doc", "edit_doc"] {
        for ((name, field, from_a, from_b), (step_a, step_b)) in cases.iter().zip(&steps) {
            let id = a.create_doc("list", &start.to_string())?;
            a.sync(&["list"])?;
            b.sync(&["list"])?;
            if how == "update_doc" {
                a.update_doc("list", &id, &from_a.to_string())?;
                b.update_doc("list", &id, &from_b.to_string())?;
            } else {
                a.edit_doc("list", &id, &step_a.to_string(), None)?;
                b.edit_doc("list", &id, &step_b.to_string(), None)?;
            }
            for app in [&a, &b, &a] {
                app.sync(&["list"])?;
            }
            let read = |app: &App| -> Result<Value> { Ok(serde_json::from_str::<Value>(&app.doc("list", &id)?.context("gone")?)?[*field].clone()) };
            let (on_a, on_b) = (read(&a)?, read(&b)?);
            let text = on_a.to_string();
            let shown = if text.len() > 90 { format!("{}…{}", &text[..24], &text[text.len() - 24..]) } else { text };
            println!("{how:10} {name:18} {} {shown}", if on_a == on_b { "same on both:" } else { "DIFFERENT:" });
        }
    }
    drop((a, b));
    std::fs::remove_dir_all(&dir)?;
    Ok(())
}
