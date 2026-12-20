// What the topic screens show: short topic and subtopic names, each standing for one or more syllabus sections.
// The maths guides have no short names (only long descriptions), so their subtopics are written here by hand and
// grouped the way students revise them. Other subjects use the guide's own names, cleaned up. Questions are still
// matched against the guide's text for each section, so a subtopic here = the union of its sections.
// Any guide section not listed here still appears (under its guide name), so nothing becomes unreachable when a
// guide changes.

const MATHS_TOPICS = { "Topic 1": "Number & Algebra", "Topic 2": "Functions", "Topic 3": "Geometry & Trigonometry", "Topic 4": "Statistics & Probability", "Topic 5": "Calculus" };
const MATHS_SHORT = { "Topic 1": "Algebra", "Topic 2": "Functions", "Topic 3": "Geometry", "Topic 4": "Stats", "Topic 5": "Calculus" };

// [name, short (for file names), sections...]   section "1.2" means "SL 1.2" or "AHL 1.2"
const CURATED = {
  "mathematics analysis and approaches": {
    topics: MATHS_TOPICS,
    shorts: MATHS_SHORT,
    subs: {
      "Topic 1": [
        ["Sequences & Series", "Sequences", "1.2", "1.3", "1.8"],
        ["Financial Maths", "Finance", "1.4"],
        ["Exponents & Logs", "Exponents", "1.1", "1.5", "1.7"],
        ["Binomial Theorem", "Binomial", "1.9"],
        ["Proofs", "Proofs", "1.6", "1.15"],
        ["Counting Principles", "Counting", "1.10"],
        ["Partial Fractions", "PartialFractions", "1.11"],
        ["Complex Numbers", "Complex", "1.12", "1.13", "1.14"],
        ["Systems of Equations", "Systems", "1.16"],
      ],
      "Topic 2": [
        ["Lines & Graphs", "Graphs", "2.1", "2.2", "2.3", "2.4"],
        ["Composite & Inverse Functions", "Composite", "2.5"],
        ["Quadratics", "Quadratics", "2.6", "2.7"],
        ["Rational Functions", "Rational", "2.8", "2.13"],
        ["Exponential Functions", "Exponential", "2.9"],
        ["Solving Equations", "Equations", "2.10"],
        ["Transformations", "Transformations", "2.11", "2.16"],
        ["Polynomials", "Polynomials", "2.12"],
        ["Odd & Even Functions", "OddEven", "2.14"],
        ["Inequalities", "Inequalities", "2.15"],
      ],
      "Topic 3": [
        ["3D Shapes & Volume", "3D", "3.1"],
        ["Triangle Trigonometry", "Triangles", "3.2", "3.3"],
        ["Radians, Arcs & Sectors", "Radians", "3.4"],
        ["Trig Identities", "Identities", "3.5", "3.6", "3.9", "3.10"],
        ["Trig Functions & Equations", "TrigEquations", "3.7", "3.8", "3.11"],
        ["Vectors", "Vectors", "3.12", "3.13", "3.16"],
        ["Lines & Planes", "LinesPlanes", "3.14", "3.15", "3.17", "3.18"],
      ],
      "Topic 4": [
        ["Data & Sampling", "Data", "4.1", "4.2"],
        ["Averages & Spread", "Averages", "4.3"],
        ["Correlation & Regression", "Regression", "4.4", "4.10"],
        ["Probability", "Probability", "4.5", "4.6", "4.11", "4.13"],
        ["Discrete Random Variables", "Discrete", "4.7", "4.14"],
        ["Binomial Distribution", "BinomialDist", "4.8"],
        ["Normal Distribution", "Normal", "4.9", "4.12"],
      ],
      "Topic 5": [
        ["Limits & First Derivatives", "Limits", "5.1", "5.3", "5.12", "5.13"],
        ["Differentiation Rules", "DiffRules", "5.6", "5.14", "5.15"],
        ["Tangents & Normals", "Tangents", "5.4"],
        ["Stationary Points & Optimisation", "Optimisation", "5.2", "5.7", "5.8"],
        ["Kinematics", "Kinematics", "5.9"],
        ["Integration", "Integration", "5.5", "5.10", "5.11", "5.16"],
        ["Areas & Volumes", "Volumes", "5.17"],
        ["Differential Equations", "DiffEq", "5.18"],
        ["Maclaurin Series", "Maclaurin", "5.19"],
      ],
    },
  },
  "mathematics applications and interpretation": {
    topics: MATHS_TOPICS,
    shorts: MATHS_SHORT,
    subs: {
      "Topic 1": [
        ["Standard Form & Approximation", "StandardForm", "1.1", "1.6"],
        ["Sequences & Series", "Sequences", "1.2", "1.3", "1.11"],
        ["Financial Maths", "Finance", "1.4", "1.7"],
        ["Exponents & Logs", "Exponents", "1.5", "1.9"],
        ["Equations & Technology", "Equations", "1.8", "1.10"],
        ["Complex Numbers", "Complex", "1.12", "1.13"],
        ["Matrices", "Matrices", "1.14", "1.15"],
      ],
      "Topic 2": [
        ["Lines & Functions", "Graphs", "2.1", "2.2", "2.3", "2.4"],
        ["Modelling", "Modelling", "2.5", "2.6", "2.9"],
        ["Composite Functions & Transformations", "Transformations", "2.7", "2.8"],
        ["Logarithmic Scales", "LogScales", "2.10"],
      ],
      "Topic 3": [
        ["3D Shapes & Volume", "3D", "3.1"],
        ["Triangle Trigonometry", "Triangles", "3.2", "3.3"],
        ["Arcs & Sectors", "Arcs", "3.4"],
        ["Voronoi Diagrams", "Voronoi", "3.5", "3.6"],
        ["Radians & the Unit Circle", "Radians", "3.7", "3.8"],
        ["Matrix Transformations", "MatrixTransformations", "3.9"],
        ["Vectors", "Vectors", "3.10", "3.11", "3.12", "3.13"],
        ["Graph Theory", "GraphTheory", "3.14", "3.15", "3.16"],
      ],
      "Topic 4": [
        ["Data & Sampling", "Data", "4.1", "4.2", "4.12"],
        ["Averages & Spread", "Averages", "4.3"],
        ["Correlation & Regression", "Regression", "4.4", "4.10", "4.13"],
        ["Probability", "Probability", "4.5", "4.6"],
        ["Discrete Distributions", "Distributions", "4.7", "4.8", "4.17"],
        ["Normal Distribution", "Normal", "4.9", "4.14", "4.15"],
        ["Hypothesis Testing", "Hypothesis", "4.11", "4.16", "4.18"],
        ["Markov Chains", "Markov", "4.19"],
      ],
      "Topic 5": [
        ["Differentiation", "Differentiation", "5.1", "5.2", "5.3", "5.4", "5.9", "5.10"],
        ["Optimisation", "Optimisation", "5.6", "5.7"],
        ["Integration & Areas", "Integration", "5.5", "5.8", "5.11", "5.12"],
        ["Kinematics", "Kinematics", "5.13"],
        ["Differential Equations", "DiffEq", "5.14", "5.15", "5.16", "5.17", "5.18"],
      ],
    },
  },
  // older guides where only the options could be read: give the options their names
  "sports exercise and health science": {
    topics: { A: "Option A · Optimizing physiological performance", B: "Option B · Psychology of sports", C: "Option C · Physical activity and health", D: "Option D · Nutrition for sports, exercise and health" },
  },
  "computer science": {
    // in paper titles: "Networks" rather than "Theme A2"
    titles: { A1: "Computer fundamentals", A2: "Networks", A3: "Databases", A4: "Machine learning", B1: "Computational thinking", B2: "Programming", B3: "OOP", B4: "ADTs" },
  },
  economics: {
    titles: { "Unit 1": "Introduction to economics", "Unit 2": "Microeconomics", "Unit 3": "Macroeconomics", "Unit 4": "The global economy" },
  },
};

const norm = (s) => s.toLowerCase().replace(/[^a-z]+/g, " ").trim();
const section = (code) => code.replace(/^(SL|AHL) ?/, "");

/** A guide heading made readable: no "(8 hours)", no trailing "…", long descriptions cut at the first clause. */
export function cleanName(name) {
  let s = String(name || "").replace(/\((\d+ hours?|HL only)\)/gi, "").replace(/[…]+$/, "").replace(/\s+/g, " ").trim();
  if (s.length > 48) s = s.split(/[,:;(]/)[0].trim();
  if (s.length > 60) s = `${s.slice(0, 57).trim()}…`;
  return s;
}

/** Short code for file names: "SL 1.2" -> "1.2", "Structure 1.1" -> "S1.1". */
export const shortCode = (c) => c.replace(/^(SL|AHL) ?/, "").replace(/^Structure ?/, "S").replace(/^Reactivity ?/, "R");

/**
 * Topics for the subject at this level:
 * [{key, name, title, short, subs: [{name, label, short, codes: [guide codes], hl}]}]
 */
export function topicGroups(subjectName, syllabus, hlOk = true) {
  const cur = CURATED[norm(subjectName)] || {};
  const groups = [];
  for (const th of syllabus?.themes || []) {
    const avail = th.subs.filter((s) => hlOk || !(s.hl || /\(HL only\)/i.test(s.name)));
    if (!avail.length) continue;
    const bySection = new Map(avail.map((s) => [section(s.code), s]));
    const used = new Set();
    const subs = [];
    for (const [name, short, ...secs] of cur.subs?.[th.key] || []) {
      const got = secs.map((x) => bySection.get(x)).filter(Boolean);
      if (!got.length) continue;
      got.forEach((s) => used.add(s.code));
      subs.push({ name, label: name, short, codes: got.map((s) => s.code), hl: got.every((s) => s.hl), curated: true });
    }
    for (const s of avail) {
      if (used.has(s.code)) continue;
      const name = cleanName(s.name) || s.code;
      const curated = !!cur.subs;
      subs.push({ name, label: curated ? name : `${shortCode(s.code)}  ${name}`, short: shortCode(s.code), codes: [s.code], hl: !!s.hl || /\(HL only\)/i.test(s.name) });
    }
    const guideName = cleanName(th.name.replace(/^\d+\s+/, ""));
    const name = cur.topics?.[th.key] || (guideName ? `${th.key} · ${guideName}` : th.key);
    const short = cur.shorts?.[th.key] || shortCode(th.key);
    // in titles: "Number & Algebra", "Option A", "Theme A", "Structure 1"
    const title = cur.titles?.[th.key] || (cur.topics?.[th.key] ? cur.topics[th.key].replace(/ · .*/, "") : th.key.length <= 2 ? `Theme ${th.key}` : th.key);
    groups.push({ key: th.key, name, title, short, subs });
  }
  return groups;
}
