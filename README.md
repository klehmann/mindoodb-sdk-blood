# MindooDB for Blood

[MindooDB](https://www.mindoodb.com) is a database that people share: documents and files that are on the device, work without a
connection, and sync with others through a server that cannot read them. This is MindooDB for [Blood](https://blood-lang.org): for
programs on a computer, and for apps in [Blood Native](https://github.com/erkamyaman/blood-native).

> **Experimental.** Blood is young and changes with every version. This version is for **Blood 0.0.23** and **Blood Native 0.2.1** and
> no others. Names may still change.

```blood
let list = mindoodb.tenant("shopping").database("list")

let edits = mindoodb.Edits.new()
edits.append(mindoodb.at("tags"), "organic")
edits.write(mindoodb.at("title"), "Oat milk")
let change = list.edit(id, edits)                    // Ask<Done>
let all = list.query<Item>(mindoodb.Query {})        // Ask<Found<Item>>
```

A function of the package `mindoodb` does nothing yet. It makes an `Ask<T>`: a question whose answer is a `T`. A program runs it and has
the answer, an app gets the answer as a message:

```blood
// A program
let found = mindoodb_direct.run(all)?

// An app, in `draw`
v.call("items", mindoodb.MODULE, "ask", all.args()) { move r => .Items(all.answer(r.ok, r.body)) }
// and in `on`, for what needs no answer
cmds.call(mindoodb.MODULE, "tell", change.args())
```

## While this repository is private

You need access to it and to `mindoodb-sdk-react-native`, and this computer has to be signed in to GitHub. With the
[GitHub CLI](https://cli.github.com): `gh auth login`, then `gh auth setup-git`. Git, npm and Blood use that, and `get-library.sh` lets `gh` load
the library. Nothing of it gets into a project. Once the repositories are public none of this is needed, and no address changes.

## A program on a computer

macOS 15 on Apple silicon. For Linux, Windows and Intel there is no library yet.

**1.** `blood new shop` makes a program. In its `package.blood`, name the two packages and the folder for the library:

```blood
Package {
    name: "shop"
    entry: "shop.main"
    deps: [
        Dep { name: "mindoodb", source: .Git { url: "https://github.com/klehmann/mindoodb-sdk-blood", tag: "0.0.1", path: "mindoodb" } }
        Dep { name: "mindoodb_direct", source: .Git { url: "https://github.com/klehmann/mindoodb-sdk-blood", tag: "0.0.1", path: "direct" }, allow_ffi: true }
    ]
    ffi: Ffi { macos: Link { lib_dirs: ["mindoodb-lib"] } }
}
```

**2.** Get the packages, and the library that fits them. The script compares its SHA-256 and puts it into `mindoodb-lib`:

```sh
blood pkg lock
sh "$(blood pkg info mindoodb_direct | sed -n 's/^ *cached: //p')/get-library.sh"
echo mindoodb-lib/ >> .gitignore
```

**3.** `main.blood`:

```blood
namespace shop

@derive(std.Json)
struct Item { title: str, done: bool = false }

pub fn main() -> u8 {
    provide { std.sys.Host, mindoodb_direct.Library } {
        try { run()?; 0 } catch {
            mindoodb.Failed { why } => { let _ = try std.sys.Stdio.write_out("failed: $why\n"); 1 }
            std.sys.IoError { .. } => 1
        }
    }
}

priv fn run() needs { mindoodb_direct.Library, std.sys.Stdio } fails { mindoodb.Failed, std.sys.IoError } {
    let team = mindoodb.tenant("shopping-data")          // a directory
    let password = mindoodb.Password.Text("only for trying")
    let _ = match mindoodb_direct.run(team.status())?.at() {
        .New => mindoodb_direct.run(team.create("Our shopping", "Anna Smith/Acme", password))?
        _ => mindoodb_direct.run(team.open(password))?
    }
    let list = team.database("list")
    let _ = mindoodb_direct.run(list.create(Item { title: "Milk" }))?
    for row in mindoodb_direct.run(list.query<Item>(mindoodb.Query {}))?.rows { std.sys.Stdio.write_out("${row.fields.title}\n")? }
    let _ = mindoodb_direct.run(team.close())?
}
```

```sh
blood run shop.main
```

It writes one more line each time.

## An app in Blood Native

iOS 17 and Android 9, as a development or release build. Expo Go does not have the library. It comes with the SDK for React Native.

**1.** `npx blood-native@0.2.1 new shop` makes an app. In it:

```sh
npm install "git+https://github.com/klehmann/mindoodb-sdk-blood.git#0.0.1" \
  "git+https://github.com/klehmann/mindoodb-sdk-react-native.git#0.0.3" @ubjs/react-native@0.31.0-8
npx expo install expo-secure-store
```

**2.** Make a file `index.js`, and name it in `package.json` with `"main": "index.js"`:

```js
import 'mindoodb-blood-native'
import 'blood-native/entry'
```

**3.** In `app.json`, add `"mindoodb-react-native/expo-plugin.cjs"` to `plugins`. Without it a full reload can end a development build.

**4.** In `src/package.blood`, add to `deps`:

```blood
Dep { name: "mindoodb", source: .Git { url: "https://github.com/klehmann/mindoodb-sdk-blood", tag: "0.0.1", path: "mindoodb" } }
```

Then `npx blood-native sync && blood pkg lock`, and `npx expo run:ios` or `npx expo run:android`.

[The guide](GUIDE.md) goes on from here, with an app of thirty lines first.

## What is here

| Folder | What |
| --- | --- |
| `mindoodb` | Blood: questions, answers, `Edits`, `Query`, `Design` for views, `Syncing`. Without native code |
| `direct` | Blood: `run`, `start` and `next` for programs, by the Rust library |
| `npm` | JavaScript: the module `mindoodb-blood-native` for apps, by `mindoodb-react-native` |
| `examples` | A shared shopping list: `list` without a screen, `cli` and `app` that both use it |
| `mdb-c`, `scripts`, `tests` | The C functions of the library, how it is built and tested. See [AGENTS.md](AGENTS.md) |

## Licence

[Apache License 2.0](LICENSE): programs and apps with it can be sold, and need not be open. The library contains software of others, such
as SQLCipher. `mindoodb-lib/THIRD-PARTY.txt` has their licences, for apps it is the one of `mindoodb-react-native`. Whoever passes a
program or an app on has to show them, usually on a page "Licences".
