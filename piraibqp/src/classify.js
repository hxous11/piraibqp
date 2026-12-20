// Deterministic topic tagging: TF-IDF (words and two-word phrases) over the guide text of each
// subtopic, cosine similarity with the question text. A question is scored part by part (each part
// ends at its "[n]" or "[n marks]"), so a question gets every subtopic it really uses, weighted by marks.
// No AI; the same question always gets the same tags.
export const MODEL_VERSION = 3; // the model built from a guide
export const TAG_VERSION = 4; // how questions are matched to it (the saved question tags are redone)
const STOP = new Set(`the and for are was were that this with from which what when where who why how its their there these those
into onto than then them they your you our can could would should will may might must has have had having been being also
such each other some any all both more most many much one two three four five six seven eight nine ten use used using
between within without about above below after before during including include includes example examples e.g i.e
state outline describe explain discuss evaluate compare contrast suggest determine calculate identify deduce estimate
show draw label sketch annotate justify predict distinguish define list analyse analyze apply construct derive
question questions answer answers mark marks maximum section paper candidate candidates figure diagram graph table data
following given shown value values page continued turn over write box blank students student understanding understand
should nature science guidance application applications skills skill linking guiding topic topics level higher standard
additional only hl sl ahl note notes required requirement students' teachers concept concepts`.split(/\s+/));

// two-letter terms that carry a topic on their own (pH, Ka, Kw, IR/UV spectra)
const SHORT = new Set(["ph", "ka", "kb", "kw", "kc", "kp", "ir", "uv", "dna", "rna"]);

export function tokens(text) {
  const out = [];
  for (let w of (text.toLowerCase().match(/[a-z][a-z-]{1,}/g) || [])) {
    w = w.replace(/^-+|-+$/g, "");
    if ((w.length < 3 && !SHORT.has(w)) || STOP.has(w)) continue;
    if (w.length > 4 && w.endsWith("ies")) w = w.slice(0, -3) + "y";
    else if (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us") && !w.endsWith("is")) w = w.slice(0, -1);
    out.push(w);
  }
  return out;
}

/** Words plus adjacent word pairs ("natural selection" -> "natural_selection"), which carry most of the meaning. */
const grams = (toks) => {
  const out = [...toks];
  for (let i = 1; i < toks.length; i++) out.push(`${toks[i - 1]}_${toks[i]}`);
  return out;
};

const tf = (toks, weight = 1, into = new Map()) => {
  for (const t of grams(toks)) into.set(t, (into.get(t) || 0) + weight);
  return into;
};

/** model = {idf: {term: w}, subs: [{code, w: {term: weight}}]} (plain objects: JSON friendly) */
export function buildModel(themes) {
  const subs = themes.flatMap((t) => t.subs);
  const counts = subs.map((s) => tf(tokens(s.name), 4, tf(tokens(s.text))));
  const df = new Map();
  for (const c of counts) for (const t of c.keys()) df.set(t, (df.get(t) || 0) + 1);
  const idf = {};
  for (const [t, n] of df) idf[t] = Math.log((subs.length + 1) / (n + 0.5));
  return {
    idf,
    subs: subs.map((s, i) => {
      const w = {};
      let norm = 0;
      for (const [t, n] of counts[i]) {
        const v = (1 + Math.log(n)) * idf[t];
        if (v > 0) {
          w[t] = v;
          norm += v * v;
        }
      }
      norm = Math.sqrt(norm) || 1;
      for (const t in w) w[t] /= norm;
      return { code: s.code, w };
    }),
  };
}

function vectorOf(model, counts) {
  const v = {};
  let norm = 0;
  for (const [t, n] of counts) {
    const idf = model.idf[t];
    if (!idf || idf <= 0) continue;
    v[t] = (1 + Math.log(n)) * idf;
    norm += v[t] * v[t];
  }
  return { v, norm: Math.sqrt(norm) };
}

function scores(model, counts, allow) {
  const { v, norm } = vectorOf(model, counts);
  if (!norm) return [];
  return model.subs
    .filter((s) => !allow || allow.has(s.code))
    .map((s) => {
      let dot = 0;
      for (const t in v) if (s.w[t]) dot += v[t] * s.w[t];
      return { code: s.code, score: dot / norm };
    })
    .sort((a, b) => b.score - a.score);
}

const MIN_SCORE = 0.04;

/** Best-matching subtopic codes for a piece of text: the top one, plus a close runner-up. */
export function classify(model, text, allow = null) {
  const [a, b] = scores(model, tf(tokens(text)), allow);
  if (!a || a.score < MIN_SCORE) return [];
  return b && b.score >= a.score * 0.95 ? [a.code, b.code] : [a.code];
}

/** A question's parts: the text up to each "[n]" marks tag, with its marks (one part if there are no tags). */
export function splitParts(text, marks = null) {
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(/\[\s*(\d{1,2})\s*(?:marks?)?\s*\]/gi)) {
    parts.push({ text: text.slice(last, m.index), marks: Number(m[1]) });
    last = m.index + m[0].length;
  }
  const rest = text.slice(last);
  if (!parts.length) return [{ text, marks: marks || 1 }];
  if (/[A-Za-z]{4,}/.test(rest) && parts.length) parts.at(-1).text += rest; // trailing figure labels etc.
  return parts;
}

/**
 * Subtopics of a whole question, part by part: {codes: [most marks first], share: {code: fraction of marks}}.
 * The stem (text before the first part) gives context to every part. Falls back to the whole text.
 */
export function classifyQuestion(model, text, marks = null, allow = null) {
  const parts = splitParts(text || "", marks);
  const stemEnd = text.search(/(^|\n)\s*\(a\)/);
  const stem = parts.length > 1 && stemEnd > 0 ? tf(tokens(text.slice(0, stemEnd)), 0.5) : null;
  const got = new Map();
  let total = 0;
  for (const part of parts) {
    const counts = tf(tokens(part.text));
    if (stem) for (const [t, n] of stem) counts.set(t, (counts.get(t) || 0) + n);
    const [a, b] = scores(model, counts, allow);
    if (!a || a.score < MIN_SCORE) continue;
    total += part.marks;
    const codes = b && b.score >= a.score * 0.95 ? [a.code, b.code] : [a.code];
    for (const c of codes) got.set(c, (got.get(c) || 0) + part.marks / codes.length);
  }
  // the question read as a whole counts as much as all its parts together: it keeps the main topic first
  // when short parts ("Find the value. [2]") have little to go on
  const whole = classify(model, text || "", allow);
  if (!total && !whole.length) return { codes: [], share: {} };
  const w = total || 1;
  for (const c of whole) got.set(c, (got.get(c) || 0) + w / whole.length);
  total += whole.length ? w : 0;
  const share = {};
  for (const [c, m] of got) share[c] = Math.round((m / total) * 1000) / 1000;
  return { codes: [...got.keys()].sort((x, y) => share[y] - share[x]), share };
}
