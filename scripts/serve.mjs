// npm run serve             this checkout, over the benchmark's REWIND data
// npm run serve -- DIR      a built site, e.g. dist/site
// PORT=8010 by default.
import { existsSync } from "node:fs";
import path from "node:path";
import { startServer } from "./lib/server.mjs";

const port = Number(process.env.PORT || 8010);
const site = process.argv[2] && path.resolve(process.env.INIT_CWD || ".", process.argv[2]);
if (site && !existsSync(path.join(site, "index.html"))) {
  console.error(`serve: ${site} has no index.html; build a site with 'npm run build -- REPOSITORY'`);
  process.exit(1);
}
await startServer(port, site);
console.log(`http://localhost:${port}/`);
