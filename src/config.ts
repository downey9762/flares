// bin/config: look at the flares's settings (see src/lib/config.ts).
//
//   path      the config file's path, and whether it exists
//   check     the warnings about it, one a line (exit 1 when there are any)
//   show      every setting as the flares reads it now (file, environment, defaults)
//   get K     one setting, as table.key
//   example   flares.example.toml, generated from the schema in src/lib/configspec.ts

import { exampleToml, loadedConfig, GLOBAL } from "./lib/config";

const [cmd = "show", arg] = process.argv.slice(2);
const l = loadedConfig(true);

if (cmd === "path") {
  console.log(`${l.path}${l.exists ? "" : " (no file: the defaults are in use)"}`);
} else if (cmd === "check") {
  const all = Object.values(l.warnings).flat();
  for (const w of all) console.log(w);
  if (!all.length) console.log(l.exists ? `${l.path}: ok` : `${l.path}: no file, the defaults are in use`);
  process.exit(all.length ? 1 : 0);
} else if (cmd === "example") {
  process.stdout.write(exampleToml());
} else if (cmd === "get") {
  const [t, k] = (arg ?? "").split(".");
  const v = (l.values as any)[t]?.[k];
  if (v === undefined) {
    console.error(`no setting ${arg ?? ""} (bin/config show lists them)`);
    process.exit(2);
  }
  console.log(Array.isArray(v) ? JSON.stringify(v) : String(v));
} else if (cmd === "show") {
  console.log(`# ${l.path}${l.exists ? "" : " (no file)"}`);
  for (const [t, keys] of Object.entries(l.values)) {
    console.log(`[${t}]`);
    for (const [k, v] of Object.entries(keys as Record<string, unknown>)) console.log(`${k} = ${JSON.stringify(v)}`);
  }
  void GLOBAL;
} else {
  console.error("usage: bin/config [path|check|show|get table.key|example]");
  process.exit(2);
}
