// Local static server for a built site, or for this checkout: the chatbot and
// the eval pages over the benchmark's dataset. For the checkout, eval.html can
// also PUT its report to /eval/results/<name>.json. Localhost only.
import http from "node:http";
import { createReadStream, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const datasetDir = path.join(root, "eval", "datasets", "rewind-interviews");
export const runtimeDir = path.join(root, "node_modules", "beingdb-wasm", "prebuilt");
export const webllmDir = path.join(root, "node_modules", "@mlc-ai", "web-llm", "lib");

const results = path.join(root, "eval", "results");
// Where a built site has these folders; see scripts/build.mjs.
const mounts = { data: datasetDir, runtime: runtimeDir, "vendor/web-llm": webllmDir };
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".map": "application/json",
};

function locate(site, rel) {
  if (site) return path.join(site, rel);
  const mount = Object.keys(mounts).find((m) => rel.startsWith(`${m}/`));
  return mount ? path.join(mounts[mount], rel.slice(mount.length)) : path.join(root, rel);
}

function saveReport(req, res, rel) {
  const name = rel.match(/^eval\/results\/([\w.-]+\.json)$/)?.[1];
  if (!name) return res.writeHead(403).end();
  const chunks = [];
  let size = 0;
  req.on("data", (c) => {
    size += c.length;
    if (size > 50e6) req.destroy();
    else chunks.push(c);
  });
  req.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    try {
      JSON.parse(body);
    } catch {
      return res.writeHead(400).end("not JSON");
    }
    mkdirSync(results, { recursive: true });
    writeFileSync(path.join(results, name), body);
    res.writeHead(201).end();
  });
}

function handler(site, req, res) {
  let rel;
  try {
    rel = path.posix.normalize(decodeURIComponent(new URL(req.url, "http://localhost").pathname)).replace(/^\/+/, "");
  } catch {
    return res.writeHead(400).end();
  }
  if (rel.startsWith("..") || rel.includes("\\")) return res.writeHead(403).end();
  if (req.method === "PUT" && !site) return saveReport(req, res, rel);
  if (req.method !== "GET" && req.method !== "HEAD") return res.writeHead(405).end();

  let file = locate(site, rel);
  try {
    if (statSync(file).isDirectory()) {
      // Relative URLs in a folder's page need the trailing slash.
      if (rel && !rel.endsWith("/")) return res.writeHead(301, { Location: `/${rel}/` }).end();
      file = path.join(file, "index.html");
    }
    statSync(file);
  } catch {
    return res.writeHead(404).end("not found");
  }
  res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
  if (req.method === "HEAD") return res.end();
  createReadStream(file).pipe(res);
}

/** Serves `site`, a built site, or this checkout when it is omitted. */
export function startServer(port, site) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => handler(site, req, res));
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}
