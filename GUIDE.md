# Guide

> **Words you need**
>
> - A **tenant** is what a group of people shares: a family, a team, a company. It has its own keys, and nobody outside can read it.
> - A **database** is a part of a tenant, such as `team.database("list")`. It is there as soon as you write to it.
> - A **document** is a JSON object with an id, a history and files. Changes that two people make at the same time are merged.
> - The **administrator** founded the tenant and lets others in.
> - A **sync** exchanges what is new with a server. Until then everything stays on the device, and nothing waits for it.

All functions of `mindoodb` make an `Ask<T>`. Below, `run` stands for `mindoodb_direct.run`; in an app the same `Ask` goes to `v.call`.
Your types need `@derive(std.Json)`. Give fields that may be missing a default value.

## An app

`src/main.blood`, after the steps of the [README](README.md):

```blood
namespace app

@derive(Eq, std.Json)
pub struct Item { pub title: str = "" }

@derive(Eq, std.Json)
pub struct State {
    pub tenant: mindoodb.Status = mindoodb.Status {}
    pub items: Vec<mindoodb.Doc<Item>> = []
    /// Counts the changes. A new key makes a new call.
    pub looks: u64 = 0
    pub why: str = ""
}
pub enum Msg {
    Status(std.Result<mindoodb.Status, mindoodb.Failed>)
    Items(std.Result<mindoodb.Found<Item>, mindoodb.Failed>)
    Changed
    Add
}

priv fn team() -> mindoodb.Tenant { mindoodb.tenant("shopping") }

pub fn on(mut s: State, move msg: Msg, mut cmds: native.Cmds<Msg>) {
    match move msg {
        .Status(r) => match move r { .Ok(now) => { s.tenant = move now }, .Err(e) => { s.why = e.why.clone() } }
        .Items(r) => match move r { .Ok(found) => { s.items = move found.rows }, .Err(e) => { s.why = e.why.clone() } }
        .Changed => { s.looks += 1 }
        .Add => cmds.call(mindoodb.MODULE, "tell", team().database("list").create(Item { title: "Milk" }).args())
    }
}

pub fn draw(s: State, mut v: native.View<Msg>) {
    // Requests are drawn, and run once as long as their key stays the same.
    let open = match s.tenant.at() {
        .New => if s.tenant.stage.is_empty() { team().status() } else { team().create("Our shopping", "Anna Smith/Acme", .Keychain) }
        _ => team().open(.Keychain)
    }
    if !(s.tenant.at() is .Open) {
        v.call("tenant-${s.tenant.stage}", mindoodb.MODULE, "ask", open.args()) { move r => .Status(open.answer(r.ok, r.body)) }
    } else {
        let list = team().database("list")
        let all = list.query<Item>(mindoodb.Query {})
        v.listen("changes", mindoodb.MODULE, "changes", list.changes()) { move _ => .Changed }
        v.call("items-${s.looks}", mindoodb.MODULE, "ask", all.args()) { move r => .Items(all.answer(r.ok, r.body)) }
    }
    v.col("page", native.Style { flex: 1.0, padding: 24.0, padding_top: 80.0, gap: 12.0 }) { v =>
        v.button("add", "Add milk", .Add, native.Style { font_size: 20.0 })
        for row in s.items { v.text(row.id, row.fields.title, native.Style { font_size: 17.0 }) }
        if !s.why.is_empty() { v.text("why", s.why, native.Style {}) }
    }
}
```

- A tenant is a name here, for a directory in the documents of the app. `.Keychain` makes a password at the first start and keeps it in the
  keychain or keystore. A program has no keychain: it takes `.Text(..)`.
- `"ask"` answers. `"tell"` is for `cmds.call` in `on`, where no answer comes back. If it fails, `v.listen(key, mindoodb.MODULE,
  "problems", "[]") { r => .. }` says why.
- Tests need no database. They say what MindooDB answers:

```blood
test "the list is shown" {
    let t = native.Test.open<State, Msg>(State {}, draw, on)
    t.reply("mindoodb", 200, "{\"ok\":{\"stage\":\"open\"}}")
    t.reply("mindoodb", 200, "{\"ok\":{\"rows\":[{\"docId\":\"1\",\"fields\":{\"title\":\"Milk\"}}]}}")
    assert t.text("page/1") == "Milk"
}
```

`examples/app` is a whole app with invitations and sync.

## Change a document: `edit`

```blood
let e = mindoodb.Edits.new()
e.set(mindoodb.at("address").key("city"), "Berlin")
e.append(mindoodb.at("tags"), "new")
e.write(mindoodb.at("note"), text)
let _ = run(people.edit(id, e))?
```

**`edit` is the normal way to write.** It says what changed, so it merges with what others do in the same document at the same time, also
on devices that were offline for weeks. All steps of one `edit` happen or none.

| Step | What |
| --- | --- |
| `set`, `remove` | One field, at any depth: `at("rows").item(0).key("name")` |
| `append`, `insert`, `take` | Items of a list |
| `write` | A text shall read like this. Only what differs is stored, so two people can write in it |
| `splice` | For an editor that knows what was typed where |
| `add` | Counts, and counts of others are added. Only for numbers that `add` or `counter` made |

`set` takes what `std.Json` can write, and for what JSON does not have `mindoodb.atomic("open")` (a word that never merges), `counter(0)`,
`timestamp(ms)`, `bytes(data)` and `vector(numbers)`.

> **`update` overwrites whole fields.** If Anna changes `address.city` and Ben `address.zip` at the same time, and both use `update`, one
> of them loses the change. The same goes for lists and long texts. Use it only for fields that always change as a whole.

An editor for a long text reads `run(db.text(id, mindoodb.at("note")))` first and writes with `mindoodb.Edits.since(seen)`: what others wrote
since then stays.

## Find documents

```blood
let open = mindoodb.Query {
    filter: .Some(mindoodb.and([mindoodb.eq("done", false), mindoodb.gt("year", 2000u64)]))
    sort_by: [mindoodb.Sort.ascending("title")]
    limit: .Some(50)
}
let found = run(films.query<Film>(open))?
```

- `query` answers from summaries. They leave objects inside of a document out, unless `enable_queries(["address.city"])` names them at the
  start. `document` always has the whole document.
- `enable_search(["title"])` at the start, then `search("words", 20)`, or `text` in a `Query`.
- `view` groups by categories, with sums, page by page: a `Design` names the columns, a `Page` says what is open. With `sources` it is one view
  over several databases, also of other tenants that are open here: take `Status.id` of those.
- `aggregate` counts and adds up by fields, without the documents.
- `near` in a `Query` finds what is similar, by vectors that a model of yours made: `enable_search([], ["meaning"])` at the start. `geo` finds
  by place: `Geo.around(lat, lng, meters)`, `Geo.closest_to` and `Geo.within` for a part of a map.
- `more` in a `Query` takes the rest as JSON, such as `include`, which brings documents of other databases along, into `Doc.includes`. See
  [the queries of MindooDB](https://github.com/klehmann/MindooDB/blob/main/docs/adhoc-queries.md).
- `changed_documents` gives what changed since the last time, to keep something else up to date, such as a search index of the system.

## History and files

`history(id, from, limit)` lists the changes of a document, `document_after` reads it as it was after one of them, and `restore` brings that
back as a new change. `team.database("list").as_of(ms)` is the whole database as it was at a time, for reading, queries and views. `conflicts`
lists the fields that two people set at the same time without knowing of each other.

Files belong to a document and go from and to paths, so they can be of any size: `add_file`, `files`, `save_file`, `remove_file`.

## Agents, and the history of fields

A program that acts for somebody, such as an assistant with a language model, signs with the key of that person's device. `as_agent` is the same
database for it: everything written there says that an agent did it, also in a draft, and `Change.agent` tells it to all members. These are short
labels, never what somebody asked. The signature proves the device, not the agent.

```blood
let agent = mindoodb.Agent { via: "mcp", model: .Some("large-1"), run_id: .Some("7f3a") }     // run_id: the same for one request
let deals = team.database("deals")
let _ = run(deals.as_agent(agent).update(id, Deal { state: "won" }))?
```

`set_history_setup` says, once and for all devices, for which fields the database keeps what they had. Then

- `agent_runs` lists what agents did, one entry for each request,
- `query_history` has the values, with when each came and went and who set it,
- `durations` and `transitions` say how long a field had each value and what came after it,
- `trend` counts documents at the end of each day, week or longer, and `change_stats` counts changes, such as by person.

```blood
let _ = run(deals.set_history_setup(.Some(mindoodb.HistorySetup { fields: ["state", "amount"] })))?
for r in run(deals.agent_runs())?.runs { print("${r.by} ${r.via}: ${r.entries} changes") }
let then = run(deals.query_history(mindoodb.HistoryQuery { time: .AsOf(date), fields: .Some(["state"]) }))?
for row in then.rows { print("${row.id} ${row.value} ${row.by}") }
```

`scan_entries` gives every signed change in the order it came to this device, without its content, for a log or a check of your own.

`create_with(Creating { id_prefix: .Some("person") }, fields)` makes ids that begin with `person_`, and `Query.id_prefix` finds only those. For
databases with several kinds of documents.

## Drafts

A draft is a copy to try something out. Nobody else sees it, and it stays when the program ends:

```blood
let draft = run(team.create_draft(.Some("New prices")))?
let _ = run(draft.database("products").update(id, Price { price: 12 }))?
for database in run(draft.changes())? { print("${database.name}: ${database.changed} changed") }
let _ = run(draft.commit())?                                        // or draft.discard()
```

`drafts()` lists them. `difference` says which fields of a document changed. `commit` and `discard` also take one database, or some documents of it.

## Sync

```blood
let _ = run(team.publish("https://db.example.com", identity, identity_password))?   // once, by the administrator
let done = run(team.sync(["list"]))?
```

`publish` needs the identity file of somebody who may create tenants on that server.
[Install a MindooDB server](https://github.com/klehmann/mindoodb-rs/blob/main/README-server.md) tells how to get a server of your own, and that file.

**To test, take ours:** everybody may put a tenant on `https://demo-server1.mindoodb.com`, without an identity file. Use it for test data only, which may be deleted.

```blood
let _ = run(team.publish("https://demo-server1.mindoodb.com", "", ""))?
```

`Syncing` decides when: call `want()` after each change here (`watch`, in an app `changes`) and on the server (`follow_server`, in an app
`server_changes`), start a sync while `running`, and give the result to `done(..)`. It runs one at a time, and once more if something changed
meanwhile. `offline` and `why` tell when one failed: try again after a while. `examples/cli/main.blood` and `examples/app/src` do that.

A sync takes long the first time. A program starts it with `mindoodb_direct.start(ask)` and hears of the end from `mindoodb_direct.next(..)`.
`cancel_sync` ends it early.

**Without a server,** devices that are in the tenant can sync with each other:

```blood
let _ = run(team.start_direct("Anna's computer", .Everywhere))?    // .Network: only in the same network
for device in run(team.devices())? {
    if device.is_nearby { let _ = run(team.sync_with(device, ["list"]))? }
}
```

They have to have synced with a server once after the first `start_direct`, to know of each other. `stop_direct` ends it, and so does the end of
the program.

## Messages that nobody keeps

"Anna is typing", who looks at which document: this matters now and not in a minute. As a document it would stay in the history for good. So every
database has a channel for it. The server passes a message on to whoever listens right now, encrypted like the documents, and no device keeps it.

```blood
let live = team.database("chat").live()
let _ = run(live.send("typing", Typing { room: "lobby" }))?

let listening = run(live.follow())?              // until run(mindoodb.stop(listening))
if mindoodb_direct.next(1000)? is .Some(.Message { id, message }) {
    if id == listening && message.kind == "typing" {
        if message.read<Typing>() is .Ok(typing) { print("${message.from} is typing in ${typing.room}") }
    }
}
```

An app listens in `draw`, and sends in `on` with `"tell"`:

```blood
v.listen("live", mindoodb.MODULE, "live", live.messages()) { move r => .Heard(mindoodb.live_message(r.body)) }
```

- **`kind` is a word of yours**, up to 64 characters. The data is anything that JSON can have, up to about 8000 bytes.
- **`from` can be trusted.** The device of the sender signs each message, and those that do not fit are left out.
- **Only who is there gets it.** Nothing is sent again after the connection broke, and a message that is older than a minute is dropped. What must
  arrive belongs in a document.
- **It goes to all who use the database**, also to other devices of the same person, but not back to the program or app that sent it. With
  `live(.Some(key))`, a key of `team.keys()`, it goes to those who have the key and listen with it.
- **Send seldom.** The server takes 40 messages in ten seconds from each device. For "is typing" every three seconds is enough.
- **It needs the server.** Devices that are connected directly do not pass on these messages.

## When something goes wrong

A `Failed` has `why`, a text for people, and `kind`, for your program. Do not compare the text; it can change.

```blood
match try mindoodb_direct.run(team.sync()) {
    .Ok(now) => dbg("${now.received} new")
    .Err(e) => match e.kind {
        .Network | .Server => { offline = true }                 // try again later
        .RateLimited => { wait = e.retry_after }                 // seconds, if the server said how long
        .NotMember | .Revoked => dbg("This device has no access any more.")
        _ => dbg(e.why)
    }
}
```

| Kind | What happened | What a program can do |
|---|---|---|
| `.WrongPassword` | It does not open this tenant, the administrator's key or the sheet. | Ask again. |
| `.NoServer` | No server is set or named. | `publish` first, or go on without. |
| `.Network` | The server or the other device cannot be reached, or the connection broke. | Try again later. |
| `.Server` | The server failed or answered something unexpected. | Try again later. |
| `.RateLimited` | The server wants to be left alone for a while. | Wait, as long as it says. |
| `.AccessDenied` | The rules of the tenant do not allow it. | Say so. |
| `.NotMember` | The server does not know this device, or not any more. | Treat it like `.Revoked`. |
| `.Revoked` | An administrator took the access away. | Say so, and offer to delete the tenant here. |
| `.Wiped` | An administrator had the tenant deleted from this device. | Go back to the start. |
| `.OnlyHere` | Deleting would lose changes that are only on this device. | Sync first, or ask. |
| `.NotFound`, `.Deleted` | There is no such document, or not any more. | Leave the page. |
| `.NotHereYet` | Something it needs has not been synced yet. | Sync, then try again. |
| `.TooLarge` | Too large for this device or for the server. | Say so. |
| `.UpdateNeeded` | A newer version of the app wrote the data. | Ask for an update. |
| `.Damaged`, `.Storage` | A file is damaged, or cannot be read or written: the disk may be full. | Say so. |
| `.LinkRefused` | An invitation or a link is not good any more, or the PIN is wrong. | Ask for the PIN again, or for a new link. |
| `.RecoveryRefused` | Coming back does not work with what is there. | Show the text. |
| `.Invalid` | The call is wrong, such as a query or a formula. | Correct your program. |
| `.Bug` | A mistake in MindooDB. The text names the place. | Please report it. |
| `.Other` | Anything else. | Show the text. |

There may be more kinds in later versions, so always have a branch for the rest. After a wrong PIN, `refused` says how many more may be wrong.
`Syncing` keeps the `kind` of the last sync that failed.

## Let others in

**With a link.** The administrator makes one with `invite()`, or with `invite(7, .Some("Ben Miller/Acme"))` for one person and seven days. The other device asks:

```blood
let status = run(team.ask_to_join(mindoodb.Joining { link, name: "Ben Miller/Acme", device: "Ben's Mac" }, password))?
```

It shows `status.code`. The administrator sees the same code in `join_requests()`, compares it, and calls `decide_request(request, true)`.
Meanwhile the other device calls `enter(password)` every 15 seconds until it is `.Open`.

**Another device of your own, without an administrator.** On the new one:

```blood
let status = run(team.request_to_join("Anna Smith/Acme", "Anna's Mac", password))?   // show status.request, as a QR code or text
```

On one that is in: `run(team.add_own_device(request))?`. Then on the new one, once with the address of the server:
`run(team.enter(password, "https://db.example.com"))?`. Whoever has that device can read all that this person can, so take the text from its
screen, or compare the code of `read_request` first. `own_devices` lists them, `remove_own_device` ends it.
The list also names the ways back that are set up, as "Rescue device" and "Paper rescue device": keep them.

**An administrator with more than one device.** At first only the device that founded the tenant has the administrator's key. Split, any two devices
of the person open it together:

```blood
let sheet = run(laptop.admin_key().share())?   // after a second device was added. Print sheet.code: nobody can show it again
```

From then on, whatever only an administrator can do needs the open key. This asks the other devices, and waits while one of them answers:

```blood
if run(tablet.admin_key().ask_and_wait("Let Ben in"))?.access == .Open {     // for five minutes
    let _ = run(tablet.administration().add_to_group("Editors", ["Ben Miller/Acme"]))?
}

// On the other device, after a sync. Show the reason, and let the person decide:
for request in run(laptop.admin_key().requests())? { let _ = run(laptop.admin_key().answer(request, true))? }
```

It waits for ten minutes, or as many seconds as you say, and is `.Refused` if the person said no, or `.Asked` if nobody answered. A program that has
something else to do takes `mindoodb_direct.start`. The other device has to look: after each `sync`, and `sync` when the server has something new.
`ask` does not wait: then look at `state()` after each `sync`.
`open(code)` takes the printed code instead, also there only at a device of the person.

- **Nothing is split by itself.** Call `share` right after the second device was added. With only one device it fails.
- A device that is added while the key is locked gets no part: open the key and call `share` again. `state()` lists the devices with a part.
- Keep the printed code away from the devices. Whoever has one of them with its password, and the code, is administrator.
- An administrator needs two papers: this one opens the administrator's key but does not bring back the data. The one of
  `recovery().create_sheet` below brings back the data, but not that key. After all devices were lost, use that one first, then this one.
- After a device was lost, open the key and look at the person's own `devices` in `administration().members()`. `added_by` says which device
  added one. Remove the lost one and every one that the person does not know, call `share` again and destroy the earlier code. If one that was
  removed had added some of those that are left, `share` wants to be told which `devices` shall have a part. Print a new recovery paper, too.
- It is still the same key: a lost device with its password and an earlier code, or two lost devices, can open it.

**When all devices are lost,** nobody can bring a person back afterwards, not even the administrator. Two ways work if they are chosen in time:

```blood
let _ = run(annas.recovery().set_contacts(["Ben Miller/Acme", "Cleo Jones/Acme", "Dora Lee/Acme"]))?   // any two of them together
let paper = run(annas.recovery().create_sheet("a long password"))?                                        // to print
```

When Anna has lost her devices, two of the people call `recovery().help("Anna Smith/Acme")`, send her the `text` and tell her the `password` on the
phone. `recover("Anna's new Mac", [first, second], password)` on the new device brings everything back. It takes the paper as the only help, too.
`recovery().protection()` says what a person has of this. The same two people could also read what Anna can, so they should be people she trusts.

**Another person, without a link.** The same `request_to_join`, but the administrator calls `read_request(text)`, compares the code, and then
`decide_request(request, true)`.

## Who may do what

`team.administration()` has what administrators do. What they set applies on every device after its next sync, and on the server:

```blood
let administration = team.administration()
let _ = run(administration.add_to_group("Editors", ["Ben Miller/Acme"]))?
let _ = run(administration.set_access(mindoodb.Access { change: false, delete: false }))?      // for everybody, in all databases
let _ = run(administration.set_rule(mindoodb.AccessRule {
    operation: .Change, database: "notes", groups: ["Editors"], author: true
}))?
```

- `can(.Change, .Some(id))` of a database says whether the person at this device may do something: for a button that is missing otherwise.
- A rule can depend on fields: `conditions: mindoodb.conditions([mindoodb.condition("status", "equals", "open")])`.
- `members()` lists people and their devices. `remove_member(name)` takes somebody out, `remove_member(name, .None, true)` also has their devices
  delete the tenant at their next sync.
- More administrators: `request_to_be_admin` there, `add_admin` here. `purge` has documents deleted everywhere, `set_allowed_databases` names the
  databases there may be.

**Documents only for some people.** `create_for(["Ben Miller/Acme"], fields)` makes a document that only they and the person at this device can
read, not even the administrator. `readers`, `add_readers` and `remove_readers` change that. For whole databases, `team.keys()` makes keys that only
some people have: `create`, `share`, and `set_for_database`.

**Guests** need no tenant. An administrator allows links with `team.guests().set_access(..)`. Then `create_read_link` gives a link to a copy of one
document, and `create_upload_link` one to hand documents in:

```blood
let options = mindoodb.GuestLinkOptions { name: "Anna Smith", pin: "4711", days: 7 }
let link = run(team.guests().create_read_link("offers", id, options))?.link
let offer = run(mindoodb.Guests.open<Offer>(link, "4711"))?                 // the guest. A wrong PIN: .LinkRefused, Failed.refused
```

**For all in the tenant,** `team.provisioning()` publishes apps, the databases that devices shall sync, and settings for services.

**Another password** for this device: `change_password(old, new)`.

## What is on this device

`databases()` lists them, each with how many changes are not on the server yet. `delete_database(name, false)` takes one from this device, and
`delete_from_device(false)` the whole tenant with its keys. Both fail if something would be lost for good, unless the last argument is `true`.
The server and others keep what they have.

## Limits

- Only Blood 0.0.23 and Blood Native 0.2.1. For programs, only macOS on Apple silicon.
- `run` waits, and with it its thread. In an app nothing can wait, which is why the answers are messages.
- Not here, though other SDKs of MindooDB have it: documents and databases as an archive, words in files, files as streams instead of paths, and
  going through a view with a navigator. Views come in pages.
- A server allows a device about ten tries to enter a minute.
- In an app, tests with `blood-native test` have no database: they check what is asked and what an answer does.
- Not with Expo Go and not on the web.
