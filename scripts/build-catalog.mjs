// Write library/catalog.json: the name, the description, the apps and the
// routes of each skill of the library. Run it after tsc, because it uses the
// built catalog module. A skill folder that is not correct stops the build.
import { writeCatalog } from "../dist/node/catalog.js";

const c = writeCatalog("library");
if (c.problems.length) {
  console.error(c.problems.map((p) => `library/${p}`).join("\n"));
  process.exit(1);
}
