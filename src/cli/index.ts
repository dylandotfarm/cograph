import { main } from "./main.js";

main(process.argv.slice(2)).then(
  (code) => { if (code >= 0) process.exit(code); },
  (e) => { process.stderr.write(`cograph: ${e?.stack ?? e}\n`); process.exit(1); },
);
