// Small helpers for answering requests.
import fs from "node:fs";

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function send(res, status, body, headers = {}) {
  const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { "Content-Type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json", "Cache-Control": "no-store", ...headers });
  res.end(data);
}

export const sendPng = (res, png) =>
  send(res, 200, png, { "Content-Type": "image/png", "Content-Length": png.length, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" });

export const readBody = (req, limit) => new Promise((resolve, reject) => {
  const chunks = [];
  let n = 0;
  req.on("data", (c) => {
    n += c.length;
    if (n > limit) {
      reject(new HttpError(413, "That file is too large"));
      req.destroy();
    } else chunks.push(c);
  });
  req.on("end", () => resolve(Buffer.concat(chunks)));
  req.on("error", reject);
});

export async function readJson(req) {
  try {
    return JSON.parse((await readBody(req, 1024 * 1024)).toString("utf8") || "{}");
  } catch (e) {
    throw e instanceof HttpError ? e : new HttpError(400, "Bad JSON");
  }
}

export function sendPdf(res, file, name, inline) {
  const stat = fs.statSync(file);
  res.writeHead(200, {
    "Content-Type": "application/pdf",
    "Content-Length": stat.size,
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${name.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    "Cache-Control": "no-store",
    // shown inside piraibqp's own page, never inside another site's
    "Content-Security-Policy": "frame-ancestors 'self'",
    "X-Frame-Options": "SAMEORIGIN",
    "X-Content-Type-Options": "nosniff",
  });
  fs.createReadStream(file).pipe(res);
}
