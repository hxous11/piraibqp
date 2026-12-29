// The email asked once, the script behind the Google Sheet, and what differs on Windows.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

const HOME = (process.env.PIRAIBQP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "piraibqp-email-")));
process.env.PIRAIBQP_EMAIL_URL = "";
const { cleanEmail, hasEmail, saveEmail, sendEmail } = await import("../src/email.js");

/** packaging/email-sheet.gs with a stand-in for Google's sheet; post(body) -> its answer. */
function sheetScript() {
  const rows = [["Email", "First added"]];
  const range = (r, c, n = 1) => ({
    getValues: () => rows.slice(r - 1, r - 1 + n).map((x) => [x[c - 1]]),
    setNumberFormat() { return this; },
    setValue(v) { (rows[r - 1] ||= [])[c - 1] = v; return this; },
  });
  const sandbox = {
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheets: () => [{ getLastRow: () => rows.length, getRange: range }] }), flush() {} },
    ContentService: { MimeType: { JSON: 1 }, createTextOutput: (t) => ({ setMimeType: () => t }) },
  };
  vm.runInNewContext(fs.readFileSync(new URL("../packaging/email-sheet.gs", import.meta.url), "utf8"), sandbox);
  return { rows, post: (body) => sandbox.doPost({ postData: { contents: body } }) };
}

test("email: only real-looking addresses, in one form", () => {
  assert.equal(cleanEmail("  Some.One+ib@Example.co.uk "), "some.one+ib@example.co.uk");
  for (const bad of ["", "a", "a@b", "a@b.", "=SUM(1)@x.com", "+1@x.com", "a b@x.com", "a@x..com", "a..b@x.com", "a.@x.com", null, 5, `${"a".repeat(300)}@x.com`]) assert.equal(cleanEmail(bad), null, String(bad));
});

test("sheet script: an address is added once, however it is written", () => {
  const s = sheetScript();
  for (const e of ["one@example.com", " ONE@example.com", "two@example.com", "a.b@gmail.com", "ab+school@googlemail.com", "one@example.com"]) assert.equal(s.post(JSON.stringify({ email: e })), '{"ok":true}');
  assert.deepEqual(s.rows.slice(1).map((r) => r[0]), ["one@example.com", "two@example.com", "a.b@gmail.com"]);
  for (const bad of ["", "{", '{"email":"=1+1"}', '{"email":"nobody"}']) assert.equal(s.post(bad), '{"ok":false}');
  assert.equal(s.rows.length, 4);
});

test("email: kept when the sheet cannot be reached, sent later, and once only after a reinstall", async () => {
  const s = sheetScript();
  let up = false;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c)).on("end", () => (up ? res.end(s.post(body)) : res.writeHead(500).end()));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  process.env.PIRAIBQP_EMAIL_URL = `http://127.0.0.1:${server.address().port}`;
  const file = path.join(HOME, "email.json");
  try {
    assert.equal(hasEmail(), false);
    assert.equal(saveEmail("nope"), false);
    assert.equal(saveEmail("Me@Example.com"), true);
    await sendEmail();
    assert.equal(hasEmail(), true, "nobody is kept out by a sheet that is down");
    assert.equal(JSON.parse(fs.readFileSync(file)).sent, false);
    up = true;
    await sendEmail();
    assert.equal(JSON.parse(fs.readFileSync(file)).sent, true);
    fs.rmSync(file); // uninstalled, and installed again
    assert.equal(hasEmail(), false);
    saveEmail("me@example.com");
    await sendEmail();
    assert.equal(JSON.parse(fs.readFileSync(file)).sent, true);
    assert.equal(s.rows.length, 2, "one row");
  } finally {
    process.env.PIRAIBQP_EMAIL_URL = "";
    server.close();
    server.closeAllConnections();
  }
});

test("files: a file held for a moment is tried again, and errors say what to do", async () => {
  const { explain, rename } = await import("../src/files.js");
  const held = Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
  let n = 0;
  rename("a", "b", { tries: 5, move: () => { if (++n < 3) throw held; } });
  assert.equal(n, 3);
  assert.throws(() => rename("a", "b", { tries: 2, move: () => { throw held; } }), /EBUSY/);
  assert.match(explain(held, "Not saved."), /^Not saved\. .*close the PDF/);
  assert.equal(explain(new Error("other"), "x"), null);
});

test("site: a website that is down is not blamed on the connection", async () => {
  const { siteDown } = await import("../src/site.js");
  assert.match(siteDown(new Error("HTTP 530")), /website is down right now.*Nothing is wrong with your computer/);
  assert.match(siteDown(Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } })), /Check your internet connection/);
});

test("subjects: the last list is used when the website is down", async () => {
  const { Library } = await import("../src/library.js");
  const lib = new Library();
  lib.site = { subjects: async () => { throw new Error("down"); } };
  await assert.rejects(lib.subjects(), /down/);
  fs.mkdirSync(path.join(HOME, "index"), { recursive: true });
  fs.writeFileSync(path.join(HOME, "index", "subjects.json"), JSON.stringify({ synced: 1, list: [{ slug: "physics", name: "Physics", count: 1 }] }));
  assert.deepEqual((await lib.subjects()).map((x) => x.slug), ["physics"]);
});

test("web: another port is used when the usual one is taken by something else", async () => {
  const { startWeb } = await import("../src/web/server.js");
  const other = net.createServer((s) => s.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"));
  await new Promise((r) => other.listen(0, "127.0.0.1", r));
  const web = await startWeb({ port: other.address().port, open: false, log: () => {}, updates: false, signals: false });
  assert.notEqual(web.server.address().port, other.address().port);
  web.server.close();
  other.close();
});
