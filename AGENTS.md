# AGENTS.md

MindooDB for Blood 0.0.23, for whoever writes a program or an app with it. Changes to MindooDB itself belong in
[`mindoodb-rs`](https://github.com/klehmann/mindoodb-rs), of which this repository is made.

Read [README.md](README.md) for the setup and [GUIDE.md](GUIDE.md) for the rest. `blood show mindoodb.Tenant.ask_to_join` prints one definition, `blood map
--sig 'mindoodb.*'` all of them. Do not guess names: Blood is newer than what you learned, and `blood guide <topic>` explains it.

- Everything in `mindoodb` only makes an `Ask<T>`. Without `mindoodb_direct.run(..)`, `v.call(..)` or `cmds.call(..)` nothing happens.
- **Change documents with `edit`.** `update` overwrites whole fields and loses what others changed in them at the same time.
- In an app, `ask` belongs into `draw` with a key that changes when it shall run again. `on` can only `tell`.
- `query` leaves out objects inside of documents. Take `document`, or name the fields with `enable_queries`.
- Never write a password or an identity file into code. In an app take `.Keychain`.
- `link`: in `Joining` it is what comes after `#` in a link, or the whole text of `invite()`.
- A linker that does not find `mdb_c` means that `get-library.sh` has not run, or `lib_dirs` is missing in the `package.blood` of the program.
