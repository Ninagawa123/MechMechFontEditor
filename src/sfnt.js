/* MECHMODEL font writer: OpenType (CFF, .otf) and TrueType (.ttf), with a legacy 'kern' table.
 *
 * The CFF table comes from opentype.js; every other table is written here, so .otf and .ttf share
 * the same metrics, names and kerning.
 * Input: { family, style, version, mono, glyphs: [{name, unicodes, adv, contours}], kern: [[left, right, value]] }
 * where contours are CFF-oriented (outer counter-clockwise) lists of segments ["L", p] / ["C", c1, c2, p],
 * already placed (side bearing applied), and the first glyph is .notdef.
 */
(function (root) {
  "use strict";
  const UPM = 1000, CAP = 700, ASC = 860, DESC = -240, TYPO_ASC = 760;

  // ---- Byte writer ----
  class W {
    constructor() { this.b = []; }
    u8(v) { this.b.push(v & 255); return this; }
    u16(v) { this.b.push((v >> 8) & 255, v & 255); return this; }
    i16(v) { return this.u16(v < 0 ? v + 65536 : v); }
    u32(v) { this.b.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); return this; }
    i32(v) { return this.u32(v >>> 0); }
    tag(s) { for (let i = 0; i < 4; i++) this.u8(s.charCodeAt(i)); return this; }
    bytes(a) { for (const x of a) this.b.push(x); return this; }
    zeros(n) { for (let i = 0; i < n; i++) this.b.push(0); return this; }
    get length() { return this.b.length; }
    out() { return Uint8Array.from(this.b); }
  }

  const fixed = (v) => Math.round(v * 65536);
  function checksum(bytes) {
    let s = 0;
    for (let i = 0; i < bytes.length; i += 4) {
      s = (s + ((bytes[i] << 24) | ((bytes[i + 1] || 0) << 16) | ((bytes[i + 2] || 0) << 8) | (bytes[i + 3] || 0))) >>> 0;
    }
    return s;
  }

  function assemble(tables, sfntVersion) {
    // tables: {tag: Uint8Array}; returns the font file with checksums and head.checkSumAdjustment
    const tags = Object.keys(tables).sort();
    const n = tags.length;
    let es = 0;
    while ((1 << (es + 1)) <= n) es++;
    const sr = (1 << es) * 16;
    const hdr = new W().u32(sfntVersion).u16(n).u16(sr).u16(es).u16(n * 16 - sr);
    let off = 12 + 16 * n;
    const parts = [];
    for (const t of tags) {
      const data = tables[t];
      hdr.tag(t).u32(checksum(data)).u32(off).u32(data.length);
      const pad = (4 - (data.length % 4)) % 4;
      parts.push(data, new Uint8Array(pad));
      off += data.length + pad;
    }
    const out = new Uint8Array(off);
    out.set(hdr.out(), 0);
    let p = 12 + 16 * n, headAt = -1;
    tags.forEach((t, i) => {
      if (t === "head") headAt = p;
      out.set(parts[2 * i], p);
      p += parts[2 * i].length + parts[2 * i + 1].length;
    });
    if (headAt >= 0) {
      const adj = (0xB1B0AFBA - checksum(out)) >>> 0;
      out[headAt + 8] = adj >>> 24; out[headAt + 9] = (adj >>> 16) & 255; out[headAt + 10] = (adj >>> 8) & 255; out[headAt + 11] = adj & 255;
    }
    return out;
  }

  function readTables(buf) {
    const u = new Uint8Array(buf), dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
    const n = dv.getUint16(4), t = {};
    for (let i = 0; i < n; i++) {
      const r = 12 + 16 * i;
      const tag = String.fromCharCode(u[r], u[r + 1], u[r + 2], u[r + 3]);
      const off = dv.getUint32(r + 8), len = dv.getUint32(r + 12);
      t[tag] = u.slice(off, off + len);
    }
    return t;
  }

  // ---- Shared tables ----
  function ascii(s) { return String(s).replace(/[^\x20-\x7E]/g, ""); }
  function psName(s) { return ascii(s).replace(/[\s\[\](){}<>\/%]/g, ""); }

  function nameTable(f) {
    const ps = `${psName(f.family)}-${psName(f.style)}`;
    const recs = {
      1: f.family, 2: f.style, 3: `${ps};${f.version}`, 4: `${f.family} ${f.style}`,
      5: `Version ${f.version}`, 6: ps,
    };
    const list = [];
    for (const id of Object.keys(recs).map(Number)) {
      const s = String(recs[id]);
      // Macintosh, Roman, English
      list.push({ pid: 1, eid: 0, lid: 0, id, data: Array.from(ascii(s), (c) => c.charCodeAt(0)) });
      // Windows, Unicode BMP, en-US
      const u = [];
      for (const ch of s) { const c = ch.codePointAt(0); if (c < 0x10000) u.push(c >> 8, c & 255); }
      list.push({ pid: 3, eid: 1, lid: 0x409, id, data: u });
    }
    list.sort((a, b) => a.pid - b.pid || a.eid - b.eid || a.lid - b.lid || a.id - b.id);
    const w = new W().u16(0).u16(list.length).u16(6 + 12 * list.length);
    let off = 0;
    for (const r of list) { w.u16(r.pid).u16(r.eid).u16(r.lid).u16(r.id).u16(r.data.length).u16(off); off += r.data.length; }
    for (const r of list) w.bytes(r.data);
    return w.out();
  }

  function cmapTable(f) {
    // Format 4 subtable, referenced from Unicode BMP (0,3) and Windows BMP (3,1)
    const map = [];
    f.glyphs.forEach((g, gid) => (g.unicodes || []).forEach((u) => { if (u < 0xFFFF) map.push([u, gid]); }));
    map.sort((a, b) => a[0] - b[0]);
    const segs = [];
    for (const [u, gid] of map) {
      const s = segs[segs.length - 1];
      if (s && u === s.end + 1 && gid - u === s.delta) s.end = u;
      else segs.push({ start: u, end: u, delta: gid - u });
    }
    segs.push({ start: 0xFFFF, end: 0xFFFF, delta: 1 });
    const n = segs.length;
    let es = 0;
    while ((1 << (es + 1)) <= n) es++;
    const sr = 2 * (1 << es);
    const sub = new W().u16(4).u16(16 + 8 * n).u16(0).u16(2 * n).u16(sr).u16(es).u16(2 * n - sr);
    segs.forEach((s) => sub.u16(s.end));
    sub.u16(0);
    segs.forEach((s) => sub.u16(s.start));
    segs.forEach((s) => sub.u16((s.delta + 65536) & 0xFFFF));
    segs.forEach(() => sub.u16(0));
    const body = sub.out();
    return new W().u16(0).u16(2).u16(0).u16(3).u32(20).u16(3).u16(1).u32(20).bytes(body).out();
  }

  function kernTable(pairs) {
    // Legacy 'kern' version 0, one horizontal format 0 subtable
    const ps = pairs.filter((p) => p[2]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (!ps.length) return null;
    const n = ps.length;
    let es = 0;
    while ((1 << (es + 1)) <= n) es++;
    const sr = (1 << es) * 6;
    const w = new W().u16(0).u16(1).u16(0).u16(14 + 6 * n).u16(0x0001).u16(n).u16(sr).u16(es).u16(n * 6 - sr);
    for (const [l, r, v] of ps) w.u16(l).u16(r).i16(Math.round(v));
    return w.out();
  }

  function gposTable(pairs) {
    // GPOS with one 'kern' feature (DFLT and latn), one PairPos format 1 lookup (XAdvance of the first glyph)
    const ps = pairs.filter((p) => p[2]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (!ps.length) return null;
    const firsts = [...new Set(ps.map((p) => p[0]))];
    // PairPos subtable: header, pairSet offsets, coverage, pair sets
    const sets = firsts.map((g) => ps.filter((p) => p[0] === g));
    const hdrLen = 10 + 2 * firsts.length;
    const covLen = 4 + 2 * firsts.length;
    const pp = new W().u16(1).u16(hdrLen).u16(0x0004).u16(0).u16(firsts.length);
    let off = hdrLen + covLen;
    for (const st of sets) { pp.u16(off); off += 2 + 4 * st.length; }
    pp.u16(1).u16(firsts.length);
    firsts.forEach((g) => pp.u16(g));
    for (const st of sets) { pp.u16(st.length); for (const [, r, v] of st) pp.u16(r).i16(Math.round(v)); }
    const lookup = new W().u16(2).u16(0).u16(1).u16(8).bytes(pp.out());
    const lookupList = new W().u16(1).u16(4).bytes(lookup.out());
    const feature = new W().u16(0).u16(1).u16(0);
    const featureList = new W().u16(1).tag("kern").u16(8).bytes(feature.out());
    const langSys = new W().u16(0).u16(0xFFFF).u16(1).u16(0);
    const script = new W().u16(4).u16(0).bytes(langSys.out());          // 4 + 8 = 12 bytes
    const scriptList = new W().u16(2).tag("DFLT").u16(14).tag("latn").u16(26).bytes(script.out()).bytes(script.out());
    const sl = scriptList.out(), fl = featureList.out(), ll = lookupList.out();
    return new W().u16(1).u16(0).u16(10).u16(10 + sl.length).u16(10 + sl.length + fl.length)
      .bytes(sl).bytes(fl).bytes(ll).out();
  }

  function commonTables(f, info) {
    // info: per glyph [xMin, yMin, xMax, yMax] (or null for an empty glyph)
    const ng = f.glyphs.length;
    let xMin = 0, yMin = 0, xMax = 0, yMax = 0, first = true;
    let minL = 32767, minR = 32767, maxExt = -32768, advMax = 0, advSum = 0, advN = 0;
    f.glyphs.forEach((g, i) => {
      advMax = Math.max(advMax, g.adv);
      if (g.adv > 0) { advSum += g.adv; advN++; }
      const b = info[i];
      if (!b) return;
      if (first) { [xMin, yMin, xMax, yMax] = b; first = false; }
      xMin = Math.min(xMin, b[0]); yMin = Math.min(yMin, b[1]); xMax = Math.max(xMax, b[2]); yMax = Math.max(yMax, b[3]);
      minL = Math.min(minL, b[0]); minR = Math.min(minR, g.adv - b[2]); maxExt = Math.max(maxExt, b[2]);
    });
    if (minL === 32767) { minL = 0; minR = 0; maxExt = 0; }
    const t = {};
    const ver = parseFloat(f.version) || 1;
    t.head = new W().u32(0x00010000).i32(fixed(ver)).u32(0).u32(0x5F0F3CF5).u16(0x000B).u16(UPM)
      .u32(0).u32(Math.floor(Date.now() / 1000) + 2082844800).u32(0).u32(Math.floor(Date.now() / 1000) + 2082844800)
      .i16(xMin).i16(yMin).i16(xMax).i16(yMax).u16(0).u16(8).i16(2).i16(info.isTTF ? 1 : 0).i16(0).out();
    t.hhea = new W().u32(0x00010000).i16(ASC).i16(DESC).i16(0).u16(advMax).i16(minL).i16(minR).i16(maxExt)
      .i16(1).i16(0).i16(0).zeros(8).i16(0).u16(ng).out();
    const hm = new W();
    f.glyphs.forEach((g, i) => hm.u16(Math.max(0, Math.round(g.adv))).i16(info[i] ? info[i][0] : 0));
    t.hmtx = hm.out();
    const cps = [];
    f.glyphs.forEach((g) => (g.unicodes || []).forEach((u) => cps.push(u)));
    const os2 = new W().u16(4).i16(advN ? Math.round(advSum / advN) : 500).u16(400).u16(5).u16(0)
      .i16(650).i16(600).i16(0).i16(75).i16(650).i16(600).i16(0).i16(350)
      .i16(50).i16(300).i16(0)
      .bytes([2, 11, 8, 3, 0, 0, 0, 0, 0, 0])      // PANOSE: sans, bold-ish, condensed
      .u32(1).u32(0).u32(0).u32(0).tag("NONE")
      .u16(0x40 | 0x80)                           // REGULAR, USE_TYPO_METRICS
      .u16(Math.min(...cps)).u16(Math.min(0xFFFF, Math.max(...cps)))
      .i16(TYPO_ASC).i16(DESC).i16(0).u16(ASC).u16(-DESC)
      .u32(1).u32(0).i16(CAP).i16(CAP).u16(0).u16(32).u16(f.kern && f.kern.length ? 2 : 1);
    t["OS/2"] = os2.out();
    t.name = nameTable(f);
    t.cmap = cmapTable(f);
    t.post = new W().u32(0x00030000).i32(0).i16(-100).i16(50).u32(f.mono ? 1 : 0).u32(0).u32(0).u32(0).u32(0).out();
    const k = kernTable(f.kern || []);
    if (k) t.kern = k;                 // legacy kerning for older apps
    const gp = gposTable(f.kern || []);
    if (gp) t.GPOS = gp;
    return t;
  }

  function bboxOf(contours, pointsOnly) {
    let b = null;
    for (const segs of contours) for (const s of segs) for (const p of (pointsOnly ? [s[s.length - 1]] : s.slice(1))) {
      const x = Math.round(p[0]), y = Math.round(p[1]);
      if (!b) b = [x, y, x, y];
      else { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); }
    }
    return b;
  }

  // ---- OpenType (CFF) ----
  function makeOTF(f) {
    const ot = root.opentype || (typeof require === "function" ? require("opentype.js") : null);
    const glyphs = f.glyphs.map((g) => {
      const path = new ot.Path();
      for (const segs of g.contours) {
        const st = segs[segs.length - 1];
        const P = (p) => [Math.round(p[0]), Math.round(p[1])];
        path.moveTo(...P(st[st.length - 1]));
        for (const s of segs) {
          if (s[0] === "L") path.lineTo(...P(s[1]));
          else path.curveTo(...P(s[1]), ...P(s[2]), ...P(s[3]));
        }
        path.close();
      }
      return new ot.Glyph({ name: g.name, unicodes: g.unicodes || [], unicode: (g.unicodes || [])[0], advanceWidth: Math.round(g.adv), path });
    });
    const font = new ot.Font({ familyName: f.family, styleName: f.style, unitsPerEm: UPM, ascender: ASC, descender: DESC, glyphs });
    const cff = readTables(font.toArrayBuffer())["CFF "];
    const info = f.glyphs.map((g) => bboxOf(g.contours, false));
    const t = commonTables(f, info);
    t["CFF "] = cff;
    t.maxp = new W().u32(0x00005000).u16(f.glyphs.length).out();
    return assemble(t, 0x4F54544F);
  }

  // ---- TrueType ----
  function ttContour(segs) {
    // CFF contour -> TrueType points [x, y, onCurve], clockwise for outer contours.
    // Each cubic is split in two halves, each approximated by one quadratic.
    const pts = [];
    let cur = segs[segs.length - 1][segs[segs.length - 1].length - 1];
    const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    for (const s of segs) {
      if (s[0] === "L") { pts.push([s[1][0], s[1][1], 1]); cur = s[1]; continue; }
      const [, c1, c2, p] = s;
      const ab = lerp(cur, c1, 0.5), bc = lerp(c1, c2, 0.5), cd = lerp(c2, p, 0.5);
      const abc = lerp(ab, bc, 0.5), bcd = lerp(bc, cd, 0.5), m = lerp(abc, bcd, 0.5);
      const q = (p0, a, b, p3) => [(3 * (a[0] + b[0]) - p0[0] - p3[0]) / 4, (3 * (a[1] + b[1]) - p0[1] - p3[1]) / 4];
      const q1 = q(cur, ab, abc, m), q2 = q(m, bcd, cd, p);
      pts.push([q1[0], q1[1], 0], [m[0], m[1], 1], [q2[0], q2[1], 0], [p[0], p[1], 1]);
      cur = p;
    }
    let r = pts.map(([x, y, on]) => [Math.round(x), Math.round(y), on]).reverse();
    // Drop repeated on-curve points
    r = r.filter((p, i) => { const q = r[(i - 1 + r.length) % r.length]; return !(p[2] && q[2] && p[0] === q[0] && p[1] === q[1]); });
    return r;
  }

  function makeTTF(f) {
    const glyf = new W(), loca = [];
    const info = [];
    let maxPts = 0, maxCnt = 0;
    f.glyphs.forEach((g) => {
      loca.push(glyf.length);
      const cs = g.contours.map(ttContour).filter((c) => c.length >= 2);
      if (!cs.length) { info.push(null); return; }
      let b = null;
      for (const c of cs) for (const [x, y] of c) {
        if (!b) b = [x, y, x, y];
        else { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); }
      }
      info.push(b);
      const all = [].concat(...cs);
      maxPts = Math.max(maxPts, all.length); maxCnt = Math.max(maxCnt, cs.length);
      glyf.i16(cs.length).i16(b[0]).i16(b[1]).i16(b[2]).i16(b[3]);
      let end = -1;
      for (const c of cs) { end += c.length; glyf.u16(end); }
      glyf.u16(0);                               // no instructions
      for (const p of all) glyf.u8(p[2] ? 1 : 0); // x and y as 16-bit deltas
      let px = 0, py = 0;
      for (const p of all) { glyf.i16(p[0] - px); px = p[0]; }
      for (const p of all) { glyf.i16(p[1] - py); py = p[1]; }
      while (glyf.length % 4) glyf.u8(0);
    });
    loca.push(glyf.length);
    info.isTTF = true;
    const t = commonTables(f, info);
    t.glyf = glyf.out();
    const lw = new W();
    loca.forEach((o) => lw.u32(o));
    t.loca = lw.out();
    t.maxp = new W().u32(0x00010000).u16(f.glyphs.length).u16(maxPts).u16(maxCnt).u16(0).u16(0)
      .u16(2).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0).out();
    return assemble(t, 0x00010000);
  }

  const api = { makeOTF, makeTTF, readTables };
  root.MECHSFNT = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
