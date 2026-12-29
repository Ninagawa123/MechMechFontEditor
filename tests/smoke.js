// Smoke test: build every glyph with the default settings, then write and re-read an OTF and a TTF.
// Run: node tests/smoke.js
const path = require("path");
const root = path.join(__dirname, "..");
globalThis.polygonClipping = require(path.join(root, "vendor/polygon-clipping.umd.min.js"));
globalThis.opentype = require(path.join(root, "vendor/opentype.min.js"));
const M = require(path.join(root, "src/core.js"));
const F = require(path.join(root, "src/sfnt.js"));

let failed = 0;
const check = (ok, msg) => { console.log((ok ? "ok   " : "FAIL ") + msg); if (!ok) failed++; };

const st = M.defaultState();
const built = M.buildAll(st);
const errors = M.ORDER.filter((n) => built[n].error);
check(errors.length === 0, `all ${M.ORDER.length} glyphs build` + (errors.length ? ` (errors: ${errors.join(" ")})` : ""));
check(M.ORDER.filter((n) => n !== "space").every((n) => built[n].contours.length > 0), "every glyph except space has an outline");

// The default adjustments are the zero point: nothing is marked as changed and none of them misses its vertex
const BASE = require(path.join(root, "src/defaults.js"));
check(Object.keys(st.glyphs).length === 0 && Object.keys(BASE).every((n) => M.DEFS[n]), "default adjustments belong to known glyphs");
// An old save (absolute values) of the default shapes converts to "nothing changed"; an empty one keeps the plain rule shapes
const old = M.defaultState();
old.glyphs = JSON.parse(JSON.stringify(Object.assign({}, BASE, { Q: Object.assign({ params: { tail: 0.66 } }, BASE.Q) })));
check(Object.keys(M.toRelative(old).glyphs).length === 0, "old save with the default shapes converts to zero");
const plain = M.toRelative(M.defaultState());
check(plain.glyphs.A.noBaseEdits && plain.glyphs.A.lsb === -BASE.A.lsb, "old save without adjustments keeps its shapes");

// The default edits follow the stroke: every weight builds, and the edited letters get heavier step by step
const inkOf = (g) => {
  const pts = (segs) => segs.map((s) => s[s.length - 1]);
  const area = (p) => p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;
  return Math.abs(g.contours.reduce((s, c) => s + area(pts(c)), 0));
};
const edited = Object.keys(BASE).filter((n) => BASE[n].edits);
const weights = [];
for (let w = 60; w <= 220; w += 10) { const s = M.defaultState(); s.global.stroke = w; weights.push(M.buildAll(s)); }
check(weights.every((b) => M.ORDER.every((n) => !b[n].error)), "all glyphs build from stroke 60 to 220");
const bad = edited.filter((n) => weights.some((b, i) => i && inkOf(b[n]) <= inkOf(weights[i - 1][n])));
check(bad.length === 0, "edited letters follow the stroke" + (bad.length ? ` (not: ${bad.join(" ")})` : ""));
const holes = weights.map((b) => b.A.raw.filter((c) => c.hole).map((c) => c.pts));
const tall = holes.map((h) => (h.length === 1 ? Math.max(...h[0].map((q) => q[1])) - Math.min(...h[0].map((q) => q[1])) : 0));
check(tall.every((v, i) => v > 0 && (!i || v < tall[i - 1])), "the counter of A follows the stroke");

// Same placement as the editor's font export (whole-glyph scale, then shift)
const place = (g, p) => [p[0] * (g.sc || 1) + g.dx, p[1] * (g.sc || 1) + (g.dy || 0)];
const sq = (pts) => pts.map((p) => ["L", p]);
const glyphs = [{ name: ".notdef", unicodes: [], adv: 500,
  contours: [sq([[50, 0], [450, 0], [450, 700], [50, 700]]), sq([[110, 60], [110, 640], [390, 640], [390, 60]])] }];
for (const n of M.ORDER) {
  const g = built[n];
  glyphs.push({ name: n, unicodes: M.unicodesOf(n), adv: g.adv,
    contours: g.contours.map((segs) => segs.map((s) => [s[0], ...s.slice(1).map((p) => place(g, p))])) });
}
const idx = Object.fromEntries(glyphs.map((g, i) => [g.name, i]));
const kern = [];
for (const k of st.kerning) {
  const a = M.glyphForChar(k.l), b = M.glyphForChar(k.r);
  const v = k.auto ? M.autoKern(built, a, b) : +k.v;
  if (a && b && v) kern.push([idx[a], idx[b], v]);
}
check(kern.length > 0, `automatic kerning gives ${kern.length} pairs`);

const spec = { family: "MECHMODEL", style: "Regular", version: "1.000", glyphs, kern };
for (const [kind, make] of [["otf", F.makeOTF], ["ttf", F.makeTTF]]) {
  const bytes = make(spec);
  const tables = F.readTables(bytes);
  const need = ["head", "hhea", "hmtx", "maxp", "name", "OS/2", "cmap", "post", "GPOS", "kern", kind === "otf" ? "CFF " : "glyf"];
  const missing = need.filter((t) => !(t in tables));
  check(bytes.length > 1000 && missing.length === 0, `${kind}: ${bytes.length} bytes` + (missing.length ? `, missing ${missing.join(" ")}` : ""));
}

process.exit(failed ? 1 : 0);
