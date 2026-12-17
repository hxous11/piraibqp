#!/usr/bin/env node
// Build standalone installers for a GitHub release (no Node or npm needed by the user):
//   macOS   piraibqp-<v>-macos.pkg              (Apple silicon + Intel; Installer lets you pick the location)
//   Windows piraibqp-<v>-windows-x64-setup.exe  (NSIS installer; pick the folder)
//   Linux   piraibqp_<v>_amd64.deb / _arm64.deb (installs /opt/piraibqp, `piraibqp` on PATH)
//           piraibqp-<v>-linux-x64.tar.gz / -arm64.tar.gz (any distro: unpack anywhere)
//   Updates piraibqp-<v>-app.tar.gz + SHA256SUMS.txt: installed copies download these to update themselves,
//           so upload them to every GitHub release too.
// Each bundle is a folder `piraibqp/` with the official Node.js runtime, the app and a README.
//
//   node packaging/build.mjs            all targets (the Windows installer needs NSIS: brew install makensis)
//   node packaging/build.mjs mac linux  only some
//   node packaging/build.mjs app        only the update archive (+ SHA256SUMS.txt): enough for a release
//                                       that existing installs update to; installers can be rebuilt later
//
// Runs on macOS (pkgbuild/productbuild are macOS tools). Outputs go to packaging/dist/.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const V = PKG.version;
const NODE = "24.13.0";
const CACHE = path.join(HERE, ".cache");
const WORK = path.join(HERE, "build");
const DIST = path.join(HERE, "dist");
const ID = "io.github.hxous11.piraibqp";
const REPO = "https://github.com/hxous11/piraibqp";
const want = new Set(process.argv.slice(2).length ? process.argv.slice(2) : ["mac", "windows", "linux"]);

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ["ignore", "inherit", "inherit"], ...opts });
const log = (s) => console.log(`\x1b[1m==>\x1b[0m ${s}`);
const rm = (p) => fs.rmSync(p, { recursive: true, force: true });
const mkdir = (p) => (fs.mkdirSync(p, { recursive: true }), p);
const write = (p, s, mode) => {
  mkdir(path.dirname(p));
  fs.writeFileSync(p, s);
  if (mode) fs.chmodSync(p, mode);
};

// ---------- official Node.js runtimes, checksum-verified
async function nodeArchive(name) {
  mkdir(CACHE);
  const sums = path.join(CACHE, "SHASUMS256.txt");
  const base = `https://nodejs.org/dist/v${NODE}`;
  const get = async (file, dest) => {
    const r = await fetch(`${base}/${file}`);
    if (!r.ok) throw new Error(`download ${file}: HTTP ${r.status}`);
    fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
  };
  if (!fs.existsSync(sums)) await get("SHASUMS256.txt", sums);
  const file = path.join(CACHE, name);
  if (!fs.existsSync(file)) {
    log(`Downloading ${name}`);
    await get(name, file);
  }
  const expect = fs.readFileSync(sums, "utf8").split("\n").find((l) => l.endsWith(`  ${name}`))?.split(" ")[0];
  const got = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  if (!expect || expect !== got) throw new Error(`checksum mismatch for ${name}`);
  return file;
}

/** Extract one runtime's node binary (and its LICENSE) into dir/runtime. */
async function runtime(target, dir) {
  const archives = {
    "darwin-arm64": `node-v${NODE}-darwin-arm64.tar.gz`,
    "darwin-x64": `node-v${NODE}-darwin-x64.tar.gz`,
    "linux-x64": `node-v${NODE}-linux-x64.tar.xz`,
    "linux-arm64": `node-v${NODE}-linux-arm64.tar.xz`,
    "win-x64": `node-v${NODE}-win-x64.zip`,
  };
  const a = await nodeArchive(archives[target]);
  const top = archives[target].replace(/\.(tar\.gz|tar\.xz|zip)$/, "");
  const tmp = mkdir(path.join(WORK, "rt", target));
  const exe = target.startsWith("win") ? `${top}/node.exe` : `${top}/bin/node`;
  run("tar", ["-xf", a, "-C", tmp, exe, `${top}/LICENSE`]);
  mkdir(path.join(dir, "runtime"));
  return { exe: path.join(tmp, exe), license: path.join(tmp, top, "LICENSE") };
}

// ---------- the app: package files + production dependencies (pure JS/WASM: the same on every OS)
function stageApp() {
  const app = path.join(WORK, "app");
  rm(app);
  mkdir(app);
  for (const f of ["package.json", "package-lock.json", "README.md", "LICENSE"]) fs.copyFileSync(path.join(ROOT, f), path.join(app, f));
  for (const d of ["bin", "src"]) fs.cpSync(path.join(ROOT, d), path.join(app, d), { recursive: true });
  log("Installing production dependencies");
  run("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"], {
    cwd: app,
    env: { ...process.env, npm_config_cache: path.join(path.dirname(ROOT), ".npm-cache") },
  });
  // trim what is never loaded at runtime
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (/^(test|tests|__tests__|docs|example|examples|\.github)$/.test(e.name)) rm(p);
        else walk(p);
      } else if (/\.(map|d\.ts|d\.mts|d\.cts|md|markdown)$/i.test(e.name) && !/^license/i.test(e.name)) fs.rmSync(p);
    }
  };
  walk(path.join(app, "node_modules"));
  fs.rmSync(path.join(app, "package-lock.json"));
  return app;
}

const readme = (os) => `piraibqp ${V}
==============

Build IB practice papers from real past-paper questions (verbatim, with the matching
markscheme as answer key), or add exam-style writing space to PDFs you already have.

START
${os === "mac" ? `  Double-click "Open piraibqp.command" in this folder.
  Or, in Terminal, type:  piraibqp
  (the installer links /usr/local/bin/piraibqp to this folder; if that command is not
  found, run the file "piraibqp" in this folder instead)` : os === "windows" ? `  Start menu > piraibqp, or double-click "piraibqp.cmd" in this folder.
  From a terminal (PowerShell / Command Prompt):  "<this folder>\\piraibqp.cmd"
  Windows Terminal shows the menus best.` : `  In a terminal, type:  piraibqp
  (from the .deb; with the .tar.gz run ./piraibqp in this folder, or link it into
  a folder on your PATH:  ln -s "$PWD/piraibqp" ~/.local/bin/piraibqp)`}

HOW TO USE
  piraibqp opens a page in your browser (served from this computer only) and shows
  its link in the window it starts in: keep that window open while you use it, and
  press ctrl+c there (or Library > Settings > Stop piraibqp) to stop it.
    Build    the paper is one sentence: "A 30-mark Biology paper, HL, from all paper
             types, on unity and diversity." Click a word to change it (marks, subject,
             level (HL: the whole course; SL: SL only), paper types, topics and
             subtopics), then Build paper: the paper shows in the page; Download
             PDF saves it.
             Swap replaces a question with another on the same subtopic.
    Library  your papers, Writing space (drop PDFs to add answer lines: 2 per mark)
             and Settings.
  Your papers, settings and unfinished builds are kept when piraibqp is closed.
  The terminal version:  piraibqp --cli

SETTINGS (Library > Settings, or ? on the first menu of piraibqp --cli)
  Save papers to   default folder (Documents/IB practice papers)
  Writing space    after each part / after the whole question / off; 2 lines per mark
  Keep downloaded papers  up to 200 MB / 500 MB / 1 GB / 2 GB
  Repeat check     on: avoids questions from your last 14 days / off: may repeat
  Answer key       after the questions / separate PDF / off
  Check for updates  check now (also checked every start)
  Clear cache      delete downloaded PDFs and saved topic lists

GOOD TO KNOW
  - Needs an internet connection and a web browser.
  - Questions come from every year the site has (often 2010 to now), but only the
    papers needed are downloaded. The first paper of a subject takes a minute or so
    (PDFs are downloaded once); later ones are quick. Questions used in the last 14 days are not repeated
    unless there are not enough new ones.
  - If dl.ibdocs.re does not answer, the mirror repo.ibdocs.re is used.
  - Updates: when it starts, piraibqp checks GitHub for a new version and offers to
    install it (your settings and cache are kept). Settings > Check for updates
    checks right away.
  - Other commands: piraibqp --cli | --port <n> | --no-open | refresh | cache [clear] | where | update | --help
${os === "mac" ? `
UNINSTALL
  In Terminal:  piraibqp uninstall   (or Settings > Uninstall piraibqp)
  It removes this folder, /usr/local/bin/piraibqp and the saved data (./data, or
  ~/Library/Application Support/piraibqp). Your practice papers are kept.
` : os === "windows" ? `
UNINSTALL
  Windows Settings > Apps > piraibqp > Uninstall, Uninstall.exe in this folder, or
  piraibqp's own Settings > Uninstall piraibqp. Your practice papers are kept.
` : `
UNINSTALL
  piraibqp uninstall   (or Settings > Uninstall piraibqp): removes the saved data
  (./data or ~/.local/share/piraibqp) and, for the .tar.gz, this folder.
  For the .deb, then run:  sudo apt remove piraibqp
`}
More: ${REPO}
License: AGPL-3.0-or-later (piraibqp, MuPDF). Node.js runtime: see runtime/LICENSE.
`;

const SH_LAUNCHER = (pick) => `#!/bin/sh
# piraibqp launcher: runs the bundled Node.js runtime on the bundled app.
SELF="$0"
while [ -h "$SELF" ]; do
  L=$(readlink "$SELF")
  case "$L" in /*) SELF="$L" ;; *) SELF="$(dirname "$SELF")/$L" ;; esac
done
DIR="$(cd "$(dirname "$SELF")" && pwd)"
# an update downloaded by piraibqp waits in app.new/: swap it in
if [ -f "$DIR/app.new/bin/piraibqp.js" ]; then
  rm -rf "$DIR/app.old"
  if mv "$DIR/app" "$DIR/app.old" 2>/dev/null; then
    if mv "$DIR/app.new" "$DIR/app"; then rm -rf "$DIR/app.old"; else mv "$DIR/app.old" "$DIR/app"; fi
  fi
fi
${pick}
exec "$NODE" "$DIR/app/bin/piraibqp.js" "$@"
`;

/** Folder piraibqp/ for one OS: runtime(s) + app + launcher(s) + README. */
async function bundle(os, targets) {
  const dir = path.join(WORK, os, "piraibqp");
  rm(path.join(WORK, os));
  mkdir(dir);
  fs.cpSync(path.join(WORK, "app"), path.join(dir, "app"), { recursive: true });
  for (const t of targets) {
    const { exe, license } = await runtime(t, dir);
    const name = os === "windows" ? "node.exe" : targets.length > 1 ? `node-${t.split("-")[1]}` : "node";
    fs.copyFileSync(exe, path.join(dir, "runtime", name));
    fs.chmodSync(path.join(dir, "runtime", name), 0o755);
    fs.copyFileSync(license, path.join(dir, "runtime", "LICENSE"));
  }
  write(path.join(dir, "README.txt"), os === "windows" ? readme(os).replace(/\n/g, "\r\n") : readme(os));
  if (os === "windows") {
    write(path.join(dir, "piraibqp.cmd"), [
      "@echo off",
      "rem an update downloaded by piraibqp waits in app.new: swap it in",
      'if exist "%~dp0app.new\\bin\\piraibqp.js" (',
      '  if exist "%~dp0app.old" rd /s /q "%~dp0app.old"',
      '  move "%~dp0app" "%~dp0app.old" >nul 2>nul && move "%~dp0app.new" "%~dp0app" >nul 2>nul',
      '  if not exist "%~dp0app\\bin\\piraibqp.js" if exist "%~dp0app.old" move "%~dp0app.old" "%~dp0app" >nul',
      '  if exist "%~dp0app.old" rd /s /q "%~dp0app.old"',
      ")",
      '"%~dp0runtime\\node.exe" "%~dp0app\\bin\\piraibqp.js" %*',
      "",
    ].join("\r\n"));
  } else if (os === "mac") {
    write(path.join(dir, "piraibqp"), SH_LAUNCHER(`case "$(uname -m)" in arm64) NODE="$DIR/runtime/node-arm64" ;; *) NODE="$DIR/runtime/node-x64" ;; esac
[ -x "$NODE" ] || NODE="$(ls "$DIR"/runtime/node* | head -n 1)"`), 0o755);
    write(path.join(dir, "Open piraibqp.command"), `#!/bin/sh
cd "$(dirname "$0")" && clear && ./piraibqp
echo
printf "Press enter to close this window. "
read _
`, 0o755);
  } else {
    write(path.join(dir, "piraibqp"), SH_LAUNCHER(`NODE="$DIR/runtime/node"`), 0o755);
  }
  return dir;
}

// ---------- macOS .pkg
async function mac() {
  const dir = await bundle("mac", ["darwin-arm64", "darwin-x64"]);
  // quick self-test with this Mac's own architecture
  const ver = execFileSync(path.join(dir, "piraibqp"), ["--version"], { encoding: "utf8" }).trim();
  if (ver !== V) throw new Error(`mac bundle self-test printed ${ver}`);
  const w = mkdir(path.join(WORK, "macpkg")); // installer parts; the payload root is WORK/mac (just piraibqp/)
  const scripts = mkdir(path.join(w, "scripts"));
  write(path.join(scripts, "postinstall"), `#!/bin/sh
# $2 = the folder chosen in Installer; the payload is the folder "piraibqp" inside it.
APP="$2/piraibqp"
# keep only this Mac's runtime (each is ~110 MB)
case "$(uname -m)" in
  arm64) rm -f "$APP/runtime/node-x64" ;;
  *) rm -f "$APP/runtime/node-arm64" ;;
esac
# let the Mac's user own the folder, so piraibqp can update itself and keep its data there
OWNER=$(stat -f %Su /dev/console 2>/dev/null)
if [ -n "$OWNER" ] && [ "$OWNER" != "root" ]; then chown -R "$OWNER" "$APP" 2>/dev/null || true; fi
# put "piraibqp" on PATH for Terminal (best effort)
if [ -w /usr/local/bin ] || mkdir -p /usr/local/bin 2>/dev/null; then
  ln -sf "$APP/piraibqp" /usr/local/bin/piraibqp 2>/dev/null || true
fi
exit 0
`, 0o755);
  const comp = path.join(w, "piraibqp-component.pkg");
  log("Building macOS package");
  run("pkgbuild", ["--root", path.join(WORK, "mac"), "--filter", "\\.DS_Store", "--install-location", "/Applications", "--identifier", ID, "--version", V, "--scripts", scripts, comp]);
  const res = mkdir(path.join(w, "res"));
  write(path.join(res, "welcome.html"), `<html><body style="font-family:-apple-system,Helvetica;font-size:13px">
<h2>piraibqp ${V}</h2>
<p>Build IB practice papers from real past-paper questions, or add exam-style writing space to your own PDFs.</p>
<p>This installs a folder named <b>piraibqp</b> (with a README on how to use it). By default it goes in
<b>Applications</b>; to put it somewhere else, click <b>Customize</b>, then choose <b>Other…</b> in the Location column.</p>
<p>No Node.js or anything else is needed.</p></body></html>`);
  write(path.join(res, "conclusion.html"), `<html><body style="font-family:-apple-system,Helvetica;font-size:13px">
<h2>Done</h2>
<p>Open the <b>piraibqp</b> folder where you installed it and double-click <b>Open piraibqp.command</b>,
or type <code>piraibqp</code> in Terminal. The folder's <b>README.txt</b> explains everything.</p></body></html>`);
  write(path.join(w, "distribution.xml"), `<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
  <title>piraibqp ${V}</title>
  <welcome file="welcome.html" mime-type="text/html"/>
  <conclusion file="conclusion.html" mime-type="text/html"/>
  <options customize="allow" require-scripts="false" hostArchitectures="arm64,x86_64"/>
  <domains enable_anywhere="true" enable_currentUserHome="true" enable_localSystem="true"/>
  <volume-check><allowed-os-versions><os-version min="11.0"/></allowed-os-versions></volume-check>
  <choices-outline><line choice="app"/></choices-outline>
  <choice id="app" title="piraibqp" description="The piraibqp folder: app, runtime and README." customLocation="/Applications" customLocationAllowAlternateVolumes="true">
    <pkg-ref id="${ID}"/>
  </choice>
  <pkg-ref id="${ID}" version="${V}" onConclusion="none">piraibqp-component.pkg</pkg-ref>
</installer-gui-script>
`);
  const out = path.join(DIST, `piraibqp-${V}-macos.pkg`);
  run("productbuild", ["--distribution", path.join(w, "distribution.xml"), "--resources", res, "--package-path", w, out]);
  return out;
}

// ---------- Linux .deb (+ .tar.gz)
/** Minimal ar archive (the .deb container). */
function ar(out, members) {
  const parts = [Buffer.from("!<arch>\n")];
  for (const [name, data] of members) {
    const h = `${name.padEnd(16)}${String(Math.floor(Date.now() / 1000)).padEnd(12)}${"0".padEnd(6)}${"0".padEnd(6)}${"100644".padEnd(8)}${String(data.length).padEnd(10)}\`\n`;
    parts.push(Buffer.from(h), data);
    if (data.length % 2) parts.push(Buffer.from("\n"));
  }
  fs.writeFileSync(out, Buffer.concat(parts));
}

const TAR_FLAGS = ["--uid", "0", "--gid", "0", "--uname", "root", "--gname", "root", "--no-xattrs", "--no-mac-metadata", "--format", "gnutar"];

async function linux() {
  const outs = [];
  for (const [t, debArch] of [["linux-x64", "amd64"], ["linux-arm64", "arm64"]]) {
    const dir = await bundle("linux", [t]);
    const w = path.join(WORK, "linux");
    // .tar.gz: the folder itself
    const tgz = path.join(DIST, `piraibqp-${V}-${t}.tar.gz`);
    run("tar", ["-czf", tgz, ...TAR_FLAGS, "-C", w, "piraibqp"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
    outs.push(tgz);
    // .deb: /opt/piraibqp + /usr/bin/piraibqp
    const root = path.join(w, "deb");
    rm(root);
    fs.cpSync(dir, path.join(root, "opt", "piraibqp"), { recursive: true, verbatimSymlinks: true });
    mkdir(path.join(root, "usr", "bin"));
    fs.symlinkSync("/opt/piraibqp/piraibqp", path.join(root, "usr", "bin", "piraibqp"));
    const kb = Math.ceil(Number(execFileSync("du", ["-sk", root], { encoding: "utf8" }).split("\t")[0]));
    const ctl = path.join(w, "control");
    rm(ctl);
    write(path.join(ctl, "control"), `Package: piraibqp
Version: ${V}
Architecture: ${debArch}
Maintainer: piraibqp <piraibqp@users.noreply.github.com>
Installed-Size: ${kb}
Section: education
Priority: optional
Homepage: ${REPO}
Recommends: libnss3, libatk-bridge2.0-0, libgbm1, libxkbcommon0, libxcomposite1, libxdamage1, libxrandr2, libpango-1.0-0, libcups2, libasound2 | libasound2t64
Description: IB practice papers from real past-paper questions
 Builds practice papers from verbatim IB past-paper questions with the matching
 markscheme as answer key, or adds exam-style writing space to your own PDFs.
`);
    run("tar", ["-czf", path.join(w, "control.tar.gz"), ...TAR_FLAGS, "-C", ctl, "./control"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
    run("tar", ["-czf", path.join(w, "data.tar.gz"), ...TAR_FLAGS, "-C", root, "./opt", "./usr"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
    const deb = path.join(DIST, `piraibqp_${V}_${debArch}.deb`);
    ar(deb, [["debian-binary", Buffer.from("2.0\n")], ["control.tar.gz", fs.readFileSync(path.join(w, "control.tar.gz"))], ["data.tar.gz", fs.readFileSync(path.join(w, "data.tar.gz"))]]);
    outs.push(deb);
  }
  return outs;
}

// ---------- Windows installer (NSIS)
async function windows() {
  const dir = await bundle("windows", ["win-x64"]);
  const w = path.join(WORK, "windows");
  write(path.join(w, "installer.nsi"), `Unicode true
!include "MUI2.nsh"
Name "piraibqp ${V}"
OutFile "out.exe"
InstallDir "$LOCALAPPDATA\\Programs"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 32
BrandingText "piraibqp ${V}"
VIProductVersion "${V}.0"
VIAddVersionKey "ProductName" "piraibqp"
VIAddVersionKey "FileDescription" "piraibqp installer"
VIAddVersionKey "FileVersion" "${V}"
VIAddVersionKey "LegalCopyright" "AGPL-3.0-or-later"

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TEXT "Build IB practice papers from real past-paper questions, or add exam-style writing space to your own PDFs.$\\r$\\n$\\r$\\nThis installs a folder named piraibqp (with a README on how to use it) in the location you choose next. No Node.js or anything else is needed."
!define MUI_DIRECTORYPAGE_TEXT_TOP "A folder named piraibqp will be created inside the folder below."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Start piraibqp now"
!define MUI_FINISHPAGE_RUN_FUNCTION StartApp
!define MUI_FINISHPAGE_SHOWREADME "$INSTDIR\\piraibqp\\README.txt"
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Show the README"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

!define UNKEY "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\piraibqp"

Function StartApp
  Exec '"$SYSDIR\\cmd.exe" /k ""$INSTDIR\\piraibqp\\piraibqp.cmd""'
FunctionEnd

Section "piraibqp"
  SetOutPath "$INSTDIR\\piraibqp"
  File /r "piraibqp\\*"
  WriteUninstaller "$INSTDIR\\piraibqp\\Uninstall.exe"
  CreateDirectory "$SMPROGRAMS\\piraibqp"
  CreateShortcut "$SMPROGRAMS\\piraibqp\\piraibqp.lnk" "$SYSDIR\\cmd.exe" '/k ""$INSTDIR\\piraibqp\\piraibqp.cmd""' "$INSTDIR\\piraibqp\\runtime\\node.exe" 0
  CreateShortcut "$SMPROGRAMS\\piraibqp\\README.lnk" "$INSTDIR\\piraibqp\\README.txt"
  WriteRegStr HKCU "\${UNKEY}" "DisplayName" "piraibqp"
  WriteRegStr HKCU "\${UNKEY}" "DisplayVersion" "${V}"
  WriteRegStr HKCU "\${UNKEY}" "Publisher" "piraibqp"
  WriteRegStr HKCU "\${UNKEY}" "URLInfoAbout" "${REPO}"
  WriteRegStr HKCU "\${UNKEY}" "InstallLocation" "$INSTDIR\\piraibqp"
  WriteRegStr HKCU "\${UNKEY}" "UninstallString" '"$INSTDIR\\piraibqp\\Uninstall.exe"'
  WriteRegDWORD HKCU "\${UNKEY}" "NoModify" 1
  WriteRegDWORD HKCU "\${UNKEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  ; $INSTDIR is the piraibqp folder (where Uninstall.exe lives): remove only what we installed
  RMDir /r "$INSTDIR\\app"
  RMDir /r "$INSTDIR\\runtime"
  RMDir /r "$INSTDIR\\app.new"
  RMDir /r "$INSTDIR\\app.old"
  RMDir /r "$INSTDIR\\data"
  Delete "$INSTDIR\\piraibqp.cmd"
  Delete "$INSTDIR\\README.txt"
  Delete "$INSTDIR\\Uninstall.exe"
  RMDir "$INSTDIR"
  RMDir /r "$SMPROGRAMS\\piraibqp"
  DeleteRegKey HKCU "\${UNKEY}"
SectionEnd
`);
  log("Building Windows installer (NSIS)");
  // makensis needs a UTF-8 locale (it aborts with LANG unset)
  run("makensis", ["-V2", "installer.nsi"], { cwd: w, env: { ...process.env, LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8" } });
  const out = path.join(DIST, `piraibqp-${V}-windows-x64-setup.exe`);
  fs.renameSync(path.join(w, "out.exe"), out);
  return out;
}

// ---------- main
rm(WORK);
mkdir(DIST);
stageApp();
const made = [];
// the app alone (same on every system): what installed copies download to update themselves
{
  const appTgz = path.join(DIST, `piraibqp-${V}-app.tar.gz`);
  run("tar", ["-czf", appTgz, ...TAR_FLAGS, "-C", WORK, "app"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  made.push(appTgz);
}
if (want.has("mac")) made.push(await mac());
if (want.has("linux")) made.push(...(await linux()));
if (want.has("windows")) made.push(await windows());
const sums = made.map((f) => `${crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex")}  ${path.basename(f)}`);
fs.writeFileSync(path.join(DIST, "SHA256SUMS.txt"), `${sums.join("\n")}\n`);
rm(WORK);
log("Done:");
for (const f of made) console.log(`   ${path.relative(ROOT, f)}  ${(fs.statSync(f).size / 1048576).toFixed(1)} MB`);
