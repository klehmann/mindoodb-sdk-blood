# AGENTS.md

MindooDB for Blood 0.0.23. Two different jobs: using it in a program or app, and working on it here.

## Using it

Read [README.md](README.md) for the setup and [GUIDE.md](GUIDE.md) for the rest. `blood show mindoodb.Tenant.ask_to_join` prints one definition, `blood map
--sig 'mindoodb.*'` all of them. Do not guess names: Blood is newer than what you learned, and `blood guide <topic>` explains it.

- Everything in `mindoodb` only makes an `Ask<T>`. Without `mindoodb_direct.run(..)`, `v.call(..)` or `cmds.call(..)` nothing happens.
- **Change documents with `edit`.** `update` overwrites whole fields and loses what others changed in them at the same time.
- In an app, `ask` belongs into `draw` with a key that changes when it shall run again. `on` can only `tell`.
- `query` leaves out objects inside of documents. Take `document`, or name the fields with `enable_queries`.
- Never write a password or an identity file into code. In an app take `.Keychain`.
- `link`: in `Joining` it is what comes after `#` in a link, or the whole text of `invite()`.
- A linker that does not find `mdb_c` means that `get-library.sh` has not run, or `lib_dirs` is missing in the `package.blood` of the program.

## Working on it

```sh
blood test                                 # needs tests/mindoodb-lib and examples/cli/mindoodb-lib, see direct/get-library.sh
npm test                                   # the module for apps, without React Native
blood build shop.main --release -o out/shop && out/shop
(cd examples/app && npm install && npm test && npx expo run:ios)
```

- `mdb-c/src/lib.rs` and `npm/ask.js` read the same JSON and answer in the same. Whoever changes one changes both, and the tests of both.
- `mindoodb` has no `needs` and no native code. That is what lets apps use it, so keep it so.
- `examples/app` names this repository by its address, because Blood Native leaves no place for a folder next to the app. To try what is not
  published, commit it and put `file:///path/to/this/repository` in place of the address, in `package.json` as
  `git+file:///path/to/this/repository#COMMIT`. Blood takes such an address only with `BLOOD_PKG_ALLOW_LOCAL=1`, for every command that builds.
- `scripts/release.sh` builds the library, collects the licences and writes the checksums into `direct/get-library.sh`. It needs Rust, Python and the
  source of MindooDB's core in `.core/`. It uploads nothing: commit, tag, push both, then
  `gh release create VERSION out/release/* --verify-tag`, which is where `get-library.sh` looks. Raise the version in `direct/get-library.sh`,
  `package.json` and the `package.blood` of `mindoodb` and `direct` together.
- `scripts/try-blood.sh VERSION` tries another version of Blood on a copy: check, tests and the program.
- `scripts/server.sh` runs a server for trying, with throwaway keys. It needs the programs `mdb` and `mdb-server` in `.server/`.
- The library is never committed.
