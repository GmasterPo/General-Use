"use strict";

// Small static server for the Time Clock app.
// It serves the files in this folder and builds /config.js from environment
// variables, so cloud keys are not stored in the repo.

const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".md": "text/plain; charset=utf-8",
  ".sql": "text/plain; charset=utf-8",
};

// Freebuff secrets can keep their original letter case, for example Supabase_url.
const envValue = (...names) => {
  for (const name of names) {
    if (process.env[name]) return process.env[name];
  }
  return "";
};

const publicConfig = {
  supabaseUrl: envValue("SUPABASE_URL", "Supabase_url"),
  supabaseAnonKey: envValue("SUPABASE_ANON_KEY", "Supabase_anon_key", "SUPABASE_PUBLISHABLE_KEY", "Supabase_publishable_key"),
};

http
  .createServer((req, res) => {
    let urlPath;
    try {
      urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad request");
      return;
    }

    if (urlPath === "/config.js") {
      res.writeHead(200, {
        "Content-Type": "text/javascript; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(`window.TIMECLOCK_CONFIG = ${JSON.stringify(publicConfig)};\n`);
      return;
    }

    const rel = urlPath === "/" ? "/index.html" : urlPath;
    const filePath = path.normalize(path.join(ROOT, rel));
    if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }

    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not found");
        return;
      }
      const type = MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream";
      res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
      res.end(data);
    });
  })
  .listen(PORT, HOST, () => {
    console.log(`Time Clock server listening on http://${HOST}:${PORT}`);
  });
