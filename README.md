# flares

A terminal pane that shows where every piece of work stands and lets you answer
what [Firstmate](https://github.com/kunchenguid/firstmate) is asking, in one
table: what is waiting on you, what is working, what is planned, and what
finished recently. Select a row to read its detail, answer or defer an ask,
set its priority tier, or open its report note in Obsidian.

It was the Status pane of a larger cockpit; this repository holds that pane on
its own, with the code it needs and its tests.

## Run it

```sh
bin/flares            # runs build/flares if built, else src/flares.ts under Bun
```

Quit with `q`; rerun to bring it back. It reads a Firstmate home: the directory
above this clone (or above `projects/` when the clone is `<home>/projects/flares`),
else `$FM_HOME`, else `~/firstmate`; `$FLARES_HOME` overrides all of these.

Keys: `j`/`k` or arrows move; `enter` answers; `o` opens the report; `d` or
`space` shows the whole note; `1` `2` `3` set the tier; `s` defers to a date;
`f` shows only what is open for you; `p`/`P` pick the project; `r` refreshes;
`q` quits. All of them are settings (see below).

## Without Bun: compile it

Running from source needs [Bun](https://bun.sh). `bin/build` compiles every
program (each `src/*.ts`) into a standalone binary under `build/` that needs
nothing installed:

```sh
bin/build                         # for this machine
bin/build --target=bun-darwin-x64 # for another one (any `bun build --compile` target)
bin/build --if-stale              # only what changed under src/
```

- A binary runs only on the OS and CPU it was built for, and embeds the Bun
  runtime (about 90 MB).
- Cross-built macOS binaries are ad-hoc signed. One that arrives through a
  browser or AirDrop is quarantined; `xattr -dr com.apple.quarantine build`
  clears that.
- A binary finds the Firstmate home from its own path (`<flares>/build/<name>`),
  so keep `build/` inside the clone, or set `FLARES_HOME`.
- `bin/run` prefers `build/<name>`; while Bun is installed and `src/` is newer
  than the binary, it runs the source instead.

## Settings

Everything tunable is in `<home>/config/flares.toml` (or `$FLARES_CONFIG`).
`flares.example.toml` lists each setting with its default and meaning. It is
generated from `src/lib/configspec.ts`: `bin/config example > flares.example.toml`.
A running pane picks up a saved change. `bin/config check` lists warnings.

State the pane keeps (Q-numbers, tiers, deferrals) is `<home>/data/flares/waiting.json`.
It writes nothing to Firstmate's records except through Firstmate's own scripts
(`fm-send`, `fm-captain-hold`), run with `FM_HOME` set.

## Develop

```sh
bun test
```

Layout: `src/flares.ts` is the pane; `src/lib/` holds the pure logic and
readers (`status.ts` rows, `statusview.ts` drawing, `waiting*.ts` and
`waitact.ts` asks and answers, `config*.ts` settings); `tests/` mirrors it.

Not yet done: the cockpit's Rex layout scripts (`rex/cos.lua`, `bin/*-up`) did
not come with the pane; start it in any Rex pane or terminal with `bin/flares`.
The `[status]` settings table keeps its old name.
