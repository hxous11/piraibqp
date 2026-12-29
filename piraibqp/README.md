# piraibqp

Build IB practice papers from **real past-paper questions** in your browser, or add exam-style writing space to
PDFs you already have. Start `piraibqp` and a page opens: choose a subject, tick topics (each shows how many marks
of questions there are), set the length, press **Build**, and download the PDF.

The page is served by piraibqp itself, from your computer only: your papers and PDFs stay there. The step-by-step
terminal version is still there (`piraibqp --cli`):

```
┌   piraibqp
◇  Subject      Biology
◇  Level        HL
◇  Topics       A  Unity and diversity
◇  How many marks?      30
◇  Built 16 questions · 30 marks          → BIO HL A 30m 12-12.pdf
└  Good luck!
```

Questions are copied **verbatim** from the original PDFs (vector crops: diagrams, tables, maths and
sub-parts intact). Nothing is generated or reworded. The answer key is the matching markscheme rows
(written papers) or answer cells (multiple choice).

## Install
Download the installer for your system from the [GitHub releases](https://github.com/hxous11/piraibqp/releases).
It brings its own runtime: no Node.js or anything else needed.

| System | File | Notes |
| --- | --- | --- |
| macOS 11+ (Apple silicon and Intel) | `piraibqp-<version>-macos.pkg` | Installs a `piraibqp` folder (default: Applications; **Customize → Location → Other…** to choose). |
| Windows 10/11 (x64) | `piraibqp-<version>-windows-x64-setup.exe` | Choose the folder; adds a Start-menu entry and an uninstaller. |
| Debian / Ubuntu | `piraibqp_<version>_amd64.deb` / `_arm64.deb` | `sudo apt install ./piraibqp_<version>_amd64.deb`, then `piraibqp`. |
| Other Linux | `piraibqp-<version>-linux-x64.tar.gz` / `-arm64` | Unpack anywhere and run `./piraibqp`. |

**npm**: the `piraibqp` package on npm is no longer updated (it stays at 0.5.0). If you installed it that way,
switch to an installer and remove the npm copy with `npm uninstall -g piraibqp`.

piraibqp reads the site over plain HTTPS; the browser is only used to show piraibqp's own page. (Versions up to 0.4 used a headless Chrome; 0.5
deletes the copy they downloaded.)

### Updates
Every time it starts, piraibqp asks GitHub whether there is a newer release (a GitHub release cannot reach out
to installed copies, so the app checks instead). If there is, it shows what changed and offers to update: it
downloads the new app files from the release, checks them against the release's `SHA256SUMS.txt`, and switches to
them the next time you start piraibqp. Your settings and cache are kept. If the install folder is not writable (for
example `/opt` on Linux), it tells you which file to download instead.

**Running from a git checkout** (cloned from GitHub, then `npm install -g ./piraibqp` or `node bin/piraibqp.js`): the same
offer appears. Accepting fetches the release's tag (`v<version>`) from github.com, fast-forwards the checkout to it and
reinstalls the dependencies from the lockfile (`npm ci --omit=dev --ignore-scripts`). It never overwrites work: with
uncommitted changes, or local commits the tag does not contain, it stops and tells you to run `git pull` yourself.
It moves whatever branch is checked out, and only when that branch can fast-forward to the release tag. The update is
all or nothing: `node_modules` is set aside during the install, and if the install fails the old `node_modules` and the
old commit are restored. Set `PIRAIBQP_NO_GIT_UPDATE=1` to turn it off, e.g. in a development checkout.

To check right away: **Settings → Check for updates**, or `piraibqp update`.

If your computer blocks the installer, see [If your computer blocks it](https://github.com/hxous11/piraibqp#if-your-computer-blocks-it).

Each installs a `piraibqp` folder with a `README.txt` on how to use it. Maintainers build them on a Mac with
`node packaging/build.mjs` (the Windows installer needs NSIS: `brew install makensis`); output goes to `packaging/dist/`.

**Releasing**: bump the version, then create a GitHub release tagged `v<version>` with
`piraibqp-<version>-app.tar.gz` and `SHA256SUMS.txt` attached: installed copies update themselves from those two.
`node packaging/build.mjs app` builds just them in seconds; rebuild the full installers (plain `node packaging/build.mjs`)
only now and then, for new users. Installed copies can only see releases if the repository is public.

## Use
Run `piraibqp` (or open it from the Start menu / *Open piraibqp.command*). It prints a link and opens it in your
browser; keep its window open while you use it, and press `Ctrl+C` there (or **Stop** in the page's
Settings) to stop it.

The first time, it asks for your **email**, once. The address is sent to the maker of piraibqp (a private Google Sheet,
through `packaging/email-sheet.gs`) and kept in the data folder; nothing else is sent. After a reinstall it is asked
again, but the sheet keeps each address only once. Without a connection you can carry on: it is sent later.

### In the browser
- **New paper**: choose a subject (the ones used last come first), then set the paper up on one screen: HL (the whole
  course: HL and SL papers, every topic) or SL (SL papers and SL topics only), topics (none ticked = the whole
  course), length in marks, minutes and paper types. Language acquisition subjects choose reading and/or writing
  instead of topics.
- **How many questions there are**: when a subject is opened, its papers are read in the background, and each topic
  shows the marks of questions found so far; the panel says whether there is enough for your choice. The first time
  this takes several minutes and downloads all of the subject's papers (pages are fetched slowly on purpose); you can build
  straight away. Only the questions are kept for good, so the next time the numbers are there at once. To save data,
  turn off **Settings → Count questions in the background**.
- **Building**: four steps with their progress. Going back to New paper cancels the build: nothing of it is kept, and
  its questions do not count as used. My papers, Writing space and Settings can be looked at meanwhile.
- **The paper**: its questions beside piraibqp's own reader (below them on a phone), with the answer key one click
  away. Click a question to go to it. **Swap** shows pictures of other questions for its place, on the same subtopic
  first; **Undo last swap** puts the old one back. **Build similar** opens the form with the same choices.
- **My papers**: every paper you built, unfinished ones first. Delete removes the PDF from your papers folder too.
- **Writing space**: drop PDFs to get a copy with answer lines, saved in `<papers folder>/Writing space`.
- **Settings**: answer key, lines to write on, avoiding repeats, folders and storage, updates, Stop.

The form, the papers and their state are kept between runs: a build that was running when piraibqp was stopped
shows under *Not finished* and can be resumed (papers already downloaded are reused), and finished papers can still be
downloaded and have questions swapped.

Options: `piraibqp --port 5000` (default 4747, or `PIRAIBQP_PORT`), `--no-open` (don't open the browser). If
piraibqp is already running, starting it again just opens the page. The link carries a key (kept in the data
folder) so other programs and websites cannot use the page; the server only answers on 127.0.0.1.

### In the terminal (`piraibqp --cli`)
Type to filter, `↑↓` to move, `space` to select, `enter` to confirm, `?` (on the first menu) for settings,
`ctrl+c` to quit. The first menu offers:

- **Build a practice paper** (below)
- **Add writing space to PDFs**: drag one or more PDFs, or a folder, into the terminal and press enter. It works on
  IB papers and on any numbered document (worksheets, Google Docs lists; `1.`, `1)`, `Q1`). After each question:
  marks given (`[2]`, `(6 marks)`) → a box of dotted lines, 2 per mark; no marks → plain empty space; multiple choice
  or its own answer lines → nothing. Titles and instructions before question 1 are kept. Saved next to the original
  as `<name> (lines).pdf`.
- **Settings**

### Build a practice paper
1. **Subject**: start typing. English-language subjects, plus the language acquisition courses (Language B and
   ab initio, see below).
2. **Level**: HL or SL. HL is the whole course: questions from HL and SL papers on every subtopic (a question printed
   in both is used once). SL uses SL papers only and hides HL-only subtopics. Asked only when the subject has both.
3. **Paper types**: all of them (preselected) or just some, e.g. only Paper 2. Each shows the years it covers, how
   many papers there are, and whether it comes with a case study or resource booklet. Asked when the subject has
   more than one paper type (language acquisition courses choose reading/writing instead).
4. **Topics**, then **Subtopics** (all of them, or choose). Maths has short, revision-style names written for
   piraibqp: *Number & Algebra → Sequences & Series, Exponents & Logs, Complex Numbers…*. The sciences use their
   guide's names (*A · Unity and diversity → A1.1 Water…*). HL-only subtopics are hidden for SL.
5. **Marks**: the total you want, up to 150. Questions are spread across the chosen subtopics.
6. **Duration**: 2 minutes per mark is filled in; type another number to change it.
7. **Folder**: where the PDF goes.

piraibqp starts downloading the newest papers while you pick topics, and finding questions while you answer
steps 5–7, with a green progress bar while it works.

**The paper**: page 1 starts with a short header (title; marks · minutes · questions · date; topics; a Name line),
then the questions, each with a small caption like `N25 P1B TZ1 Q1 · A1.2 · [8 marks]` (session, paper, time zone,
original number, subtopic). The answer key starts on a new page. The last page lists the **sources**: every paper used,
which questions came from it, and links to the paper and its markscheme on the site.
File names are short: `BIO HL A 30m 12-12.pdf`, `MAA SL 1.2-1.7 40m 12-12.pdf` (subject, level, topics, marks,
day-month; a number is added if the name is taken).

With the **repeat check** on (the default), questions put in a paper during the last 14 days are not picked again,
so building twice in a row gives a different paper. Only when there are not enough new ones are some of them used
again, and piraibqp says how many. With it off, questions may repeat.

### Settings (`?`)
- **Save papers to**: the default folder.
- **Writing space**: **after each part** (default), **after the whole question**, or off. After each part puts a
  box of dotted lines after (a), (b)(i), (b)(ii)... sized for that part's marks (2 lines per mark); after the whole
  question puts one box at the end. No lines are added where the paper already has its own answer lines, and a
  question is never cut through a diagram or table (that part's lines move down to the next part).
- **Keep downloaded papers**: how much space downloaded PDFs may use (200 MB, 500 MB (default), 1 GB or 2 GB).
  The least recently used are removed first; they are downloaded again if needed.
- **Repeat check**: on (default) avoids questions from your papers of the last 14 days; off lets questions repeat.
- **Answer key**: after the questions, a separate PDF, or off. Markschemes are downloaded only for the papers the
  chosen questions come from, and not at all when the key is off.
- **Check for updates**: checks GitHub now (it is also checked every time piraibqp starts).
- **Clear cache**: deletes downloaded PDFs, extracted questions, topic lists and the 14-day question history.

**Case studies and source booklets**: when questions come from a paper that is about a separate document, that
document is printed (once, from a new page, without writing space) right before those questions, which are kept
together, and its caption says which questions it is for (`Case study · M14 P1 · for Q1–Q3`). This covers Business
management paper 1 case studies (and, from 2024, the case study printed in paper 1 itself and the resources in
paper 3), Geography, ESS, History, Digital Society, ITGS and Computer science case studies, resource, source and
text booklets. It is downloaded only for the papers the chosen questions come from, and the sources page links to it.
**English A** (Language and literature, Literature): each text to analyse (paper 1) counts as 20 marks and each
essay question (paper 2) as 30, with room for a full answer; texts the IB removed for copyright reasons are skipped.

You don't pick years: piraibqp searches **every year the site has** (often 2010 to now), but downloads only
as many papers as it needs (two at a time, at most 60 per build). Papers already on your computer are searched
first; new ones are taken spread over the years (newest, oldest, middle, ...) and mixing paper 1, 2 and 3, and it
keeps going until there are enough matching questions from at least 5 different years. Every paper type (paper 1,
2, 3...) is searched for your topics, and the paper you get mixes them like a mock exam: multiple choice about 30% of
the marks, the rest shared between the written paper types, in that order. Old paper 3s (the options papers from
before the current syllabus) are used only for questions whose main topic is one you chose. The first build of a subject takes a minute or so; later ones
reuse what was downloaded, and every build adds a few more years to what is on your computer.

### Subjects
Topic lists are read from each subject's guide. They work for the current **Biology, Chemistry, Physics,
Mathematics: analysis and approaches** and **Business management** guides; for other subjects the topic step is skipped and questions come from all
topics. Scanned papers without a text layer cannot be cut into questions and are left out.

Each question is matched to subtopics part by part, weighted by marks: a question counts for your topics when its
main subtopic is one of them, or at least 30% of its marks are; questions mostly about your topics are picked first.

**Language acquisition** (French B, Spanish ab initio, Mandarin B, ...): instead of topics you choose what to practise:
- **Reading**: one text from the text booklet, followed by its questions from the question booklet (answer on the
  paper; the key is that text's markscheme table).
- **Writing**: a whole writing paper (choose one task), with lined space sized from its word limit; the key is the
  marking criteria.

Listening papers are left out, because the site has no audio for them.

Other commands: `piraibqp refresh` (re-read the site's subject list and guides), `piraibqp cache [clear]`, `piraibqp where`, `piraibqp update`, `piraibqp uninstall`.

### Uninstall
`piraibqp uninstall` (or **Settings → Uninstall piraibqp**) asks first, then removes the saved data (settings, cache,
topic lists) and the program: the installer's folder (plus `/usr/local/bin/piraibqp` on macOS), or on
Windows it starts the regular uninstaller. For the `.deb`, finish with `sudo apt remove piraibqp`. Your practice
papers are never deleted.

## Troubleshooting
- **"Could not load a page ... after 3 tries"**: the site did not answer (offline, or it is busy). Try again later.
  piraibqp paces its requests and retries each one three times.
- **"is showing a verification page"**: the site is behind a bot check, which piraibqp does not get past. Use the
  default site or another one with `PIRAIBQP_SITE`.
- If **dl.ibdocs.re** does not answer, piraibqp switches to the mirror **repo.ibdocs.re** for the rest of the run
  (`PIRAIBQP_FALLBACK` to change, or set it empty to turn this off).
- **Stale or odd results**: `piraibqp refresh` re-reads the site; `piraibqp cache clear` empties the PDF cache.
- **Anything else**: run with `DEBUG=1 piraibqp` and open an issue with the output.

## How it works
- **Site** (`src/site.js`): `https://dl.ibdocs.re` by default (`PIRAIBQP_SITE` to change), with
  `https://repo.ibdocs.re` as the mirror when it cannot be reached, read over plain HTTPS
  as `piraibqp/<version> (personal study tool)`, at most two downloads at a time with a pause between requests. It does not solve
  verification/CAPTCHA pages; if a site shows one, piraibqp stops and says so.
- **Index**: subject lists, document listings and the parsed syllabus are cached as JSON (subjects and a subject's
  paper list 14 days; its topics 30 days). Each question's subtopics are saved too, and worked out again only when
  the guide or the matching method changes. English documents only (German/Spanish/... versions are skipped),
  except for language acquisition subjects, whose papers are in the language itself.
- **PDFs** are downloaded only when needed, the first time. Extracted questions are kept (small JSON);
  the PDFs themselves are a cache capped at 500 MB (Settings) and are fetched again when a build needs a trimmed one.
- **Extraction** (`src/extract/`): MuPDF text geometry. Questions start at `N.` in the left margin; headers, footers,
  "Turn over", continuation notes and blank pages are trimmed. Marks come from `[n]` / `[Maximum marks: n]`.
- **Topics** (`src/syllabus.js`, `src/classify.js`): subtopic headings and their guide text are read from the guide PDF;
  each part of a question is matched to the subtopic whose guide wording (words and two-word phrases) it matches
  best, and the question as a whole counts as much as its parts (TF-IDF, deterministic, no AI).
  Works for the current Biology, Chemistry, Physics and Maths guides. **Business management**'s guide PDF has unreadable
  text (its fonts encode letters wrongly), so its units and subtopics are written out in `src/guides.js` from the
  guide (first assessment 2024). For other guides it cannot read, the topic step is skipped.
- **Pipeline** (`src/core.js`): open a subject, search papers, pick by marks, assemble; shared by the terminal flow
  (`src/cli.js`) and the web app (`src/web/`: `server.js` starts it and guards it, `api.js` has the addresses the page
  calls, `builds.js` the papers, `subjects.js` topics and question counts; the page is in `public/`, one file per screen
  in `public/js/screens/`, no framework). The web app keeps
  each build as a job file in `data/web/jobs/`, the build form in `data/web/draft.json` and the link key in
  `data/web/token`.
- **Composer** (`src/compose.js`): pdf-lib places the crops on A4 with captions, optional writing space, then the key and
  the sources page (with link annotations). Empty bands inside a question (room left for working, half-empty pages)
  are not copied: each crop is cut where nothing is printed for 20 pt or more, and the pieces are packed one after
  another; questions up to 260 pt tall are kept on one page. A periodic table printed before question 1 (Chemistry
  paper 1) is printed once, after the last question.
- **Computer science** uses the 2027 guide's topics (A1–A4, B1–B4), written out in `src/guides.js` from the guide's
  learning outcomes; older questions are matched to them by their wording.
- **Economics** uses the guide for first assessment 2022 (units 1–4, 31 subtopics), written out in `src/guides.js`
  from the guide's content tables. Its markschemes are read line by line when a question number is joined to the
  text above it, and questions whose extract was removed for copyright reasons are left out.

Data lives in the install folder's `data/` folder (or `PIRAIBQP_HOME`, or your OS app-data folder if that is not writable).

## Limits
- Topic tagging is keyword based: most questions land in the right subtopic, some (multi-topic or very short ones)
  do not. Check the subtopic shown in each caption.
- Papers without a markscheme on the site get "Markscheme not available" in the key.

## Development
Needs Node.js 20+ (to run from source; users get the installers).
```bash
npm install
npm test
node bin/piraibqp.js
```
## License
AGPL-3.0-or-later (piraibqp uses MuPDF, which is AGPL).

Dependencies: `@clack/prompts` (prompts), `mupdf` (PDF text/geometry, AGPL), `pdf-lib` (composition).
