/* MECHMODEL core: rule-based glyph construction (port of build_font.py).
 *
 * Every glyph is drawn as unions / differences / intersections of rectangles and slanted bands,
 * with sizes written as multiples of the stroke. The chamfer rules are applied to the finished
 * outline, so all glyphs share them; per-glyph settings and per-corner overrides sit on top.
 * Units: 1000 per em, cap height 700, y up.
 */
(function (root) {
  "use strict";
  const PC = root.polygonClipping || (typeof require === "function" ? require("polygon-clipping") : null);

  const BASE = root.MECH_DEFAULTS || (typeof require === "function" ? require("./defaults.js") : {});

  const CAP = 700, YM = 350, REF = 116;

  // ---- Global parameters (the rules every glyph follows) ----
  const GLOBAL_PARAMS = [
    { key: "stroke", def: 145, min: 60, max: 220, step: 1, label: "縦線の太さ", help: "文字の高さは 700" },
    { key: "bar_ratio", def: 0.8, min: 0.4, max: 1.2, step: 0.01, label: "横棒の太さ (×縦線)", help: "すべての横棒 = 縦線 × この値" },
    { key: "chamfer_body", def: 100, min: 0, max: 200, step: 1, label: "面取り：外側の角", help: "両側の辺が長い角の 45°カット" },
    { key: "chamfer_small", def: 0, min: 0, max: 100, step: 1, label: "面取り：小さい角", help: "線の端や縦線側の角（0 = 直角）" },
    { key: "chamfer_counter", def: 35, min: 0, max: 100, step: 1, label: "面取り：穴の角", help: "穴（カウンター）の角" },
    { key: "curve", def: 16, min: 0, max: 200, step: 1, label: "丸み：カットの端", help: "面取りカットの両端を丸める半径（0 = とがったまま）" },
    { key: "curve_tip", def: 0, min: 0, max: 200, step: 1, label: "丸み：先端（面取りしない外側の角）", help: "直角や V の先など、面取りしない外側の角の半径" },
    { key: "curve_inner", def: 0, min: 0, max: 200, step: 1, label: "丸み：内側の角", help: "縦線と横棒の付け根や穴の角など、へこんだ角の半径" },
    { key: "long_edge", def: 1.64, min: 0.5, max: 4, step: 0.01, label: "外側の角とみなす辺の長さ (×縦線)", help: "両側の辺がこれより長い角を外側の角として扱う" },
    { key: "max_angle", def: 100, min: 45, max: 170, step: 1, label: "面取りする角の最大角度", help: "これより鈍い角は面取りしない" },
    { key: "bar_step", def: 40, min: 5, max: 120, step: 1, label: "横棒の高さ 1 段の幅", help: "横棒の高さ「センター ±1, ±2」の 1 段" },
    { key: "stencil_auto", def: 0, bool: true, label: "ステンシル：穴のある文字を自動で切る", help: "穴（閉じた部分）がある文字に、縦の線を 1 本入れる" },
    { key: "stencil_pos", def: 0.5, min: 0.1, max: 0.9, step: 0.01, label: "ステンシル：自動の線の位置 (×幅)", help: "0.5 = 文字の幅の真ん中" },
    { key: "stencil_gap", def: 24, min: 2, max: 150, step: 1, label: "ステンシルの隙間", help: "ステンシル線で切る幅（文字ごとに変えることもできる）" },
    { key: "width_follow", def: 1.0, min: 0, max: 2, step: 0.01, label: "太さに合わせて幅を広げる量", help: "1 = 116 のときの穴の幅を保つ / 0 = 幅は変えない" },
    { key: "digit_width", def: 366, min: 250, max: 550, step: 1, label: "数字の幅（116 のとき）", help: "数字と多くの文字の基準の幅" },
    { key: "terminal", def: 1.55, min: 0.8, max: 3, step: 0.01, label: "端の短い縦線の長さ (×縦線)", help: "2, 3, 5, 9, S, ? の先っぽ" },
    { key: "notch", def: 0.345, min: 0, max: 0.7, step: 0.005, label: "くびれの大きさ (×縦線)", help: "8, 3, B, R, &, Q の V 字の切れこみ" },
    { key: "slab_stem", def: 1.15, min: 0.6, max: 1.6, step: 0.01, label: "1 と I の縦線 (×縦線)", help: "" },
    { key: "sidebearing", def: 0.49, min: 0, max: 1.5, step: 0.01, label: "左右の余白 (×縦線)", help: "すべての文字の左右の余白" },
    { key: "space", def: 260, min: 100, max: 600, step: 1, label: "スペースの幅", help: "" },
  ];

  function globalDefaults() {
    const g = {};
    for (const p of GLOBAL_PARAMS) g[p.key] = p.def;
    return g;
  }

  function makeCtx(gp) {
    const S = +gp.stroke, H = S * +gp.bar_ratio, WF = +gp.width_follow;
    const C = {
      CAP, YM, REF, S, H, WF,
      MB0: YM - H / 2, MB1: YM + H / 2,
      CO: +gp.chamfer_body, CS: +gp.chamfer_small, CI: +gp.chamfer_counter, CURVE: +gp.curve, CURVE_TIP: +(gp.curve_tip || 0), CURVE_INNER: +(gp.curve_inner || 0),
      LONG: +gp.long_edge * S, MAX_ANGLE: +gp.max_angle,
      SB: Math.round(+gp.sidebearing * S), HB: H, S1: +gp.slab_stem * S, TERM: +gp.terminal * S,
      NOTCH: +gp.notch * S, STEP: +gp.bar_step, GAP: +(gp.stencil_gap || 24), SAUTO: !!+gp.stencil_auto, SPOS: +(gp.stencil_pos === undefined ? 0.5 : gp.stencil_pos),
    };
    C.wd = (base) => base + 2 * (S - REF) * WF;
    C.WD = C.wd(+gp.digit_width);
    return C;
  }

  // ---- Shape helpers ----
  const R = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  // Parallelogram: edge p0->p1, and the same edge shifted left by dw (horizontal ends)
  const band = (p0, p1, dw) => [p0, p1, [p1[0] - dw, p1[1]], [p0[0] - dw, p0[1]]];
  // Horizontal width of a slanted stroke whose true thickness is t
  const slantW = (dx, dy, t) => t * Math.hypot(dx, dy) / Math.abs(dy);
  // Horizontal width dw of a band whose edges each run (total - dw) across over dy
  function bandW(total, dy, t) {
    let dw = t;
    for (let i = 0; i < 12; i++) dw = slantW(total - dw, dy, t);
    return dw;
  }
  const mirror = (ops, w) => ops.map(([k, p]) => [k, p.map(([x, y]) => [w - x, y])]);
  const rotate = (ops, w) => ops.map(([k, p]) => [k, p.map(([x, y]) => [w - x, CAP - y])]);
  const flipY = (ops) => ops.map(([k, p]) => [k, p.map(([x, y]) => [x, CAP - y])]);
  const eq = (v, x, y) => Math.abs(v[0] - x) < 0.01 && Math.abs(v[1] - y) < 0.01;

  // ---- Glyph definitions ----
  // def: { uni, width(C,p), params: {key: {def,min,max,step,label}}, rule(v,l1,l2,hole,size,g), clip, draw(w,C,p,G) }
  const DEFS = {};
  const ORDER = [];
  function def(name, d) {
    DEFS[name] = Object.assign({ clip: true, params: {}, rule: null }, d);
    ORDER.push(name);
  }
  const P = (def, min, max, step, label) => ({ def, min, max, step, label });

  // ---- Height of a middle bar: 7 levels ----
  const BAR_LEVELS = [["top", "上張り付き"], ["+2", "センター +2"], ["+1", "センター +1"], ["center", "センター"],
    ["-1", "センター -1"], ["-2", "センター -2"], ["bottom", "下張り付き"]];
  const BAR = (def = "center", custom = null) => ({
    def, label: "横棒の高さ", bar: true,
    options: custom ? BAR_LEVELS.concat([["custom", custom]]) : BAR_LEVELS,
  });
  // [bottom, top] of a middle bar between y0 and y1 (the outer bars sit inside that span)
  function barAt(C, level, y0 = 0, y1 = CAP) {
    let c;
    if (level === "top") c = y1 - 1.5 * C.H;
    else if (level === "bottom") c = y0 + 1.5 * C.H;
    else c = (y0 + y1) / 2 + (level === "center" ? 0 : (+level || 0) * C.STEP);
    return [c - C.H / 2, c + C.H / 2];
  }
  const flipLevel = (l) => ({ top: "bottom", bottom: "top", "+1": "-1", "+2": "-2", "-1": "+1", "-2": "+2" }[l] || l);

  const boxMinus = (w, C, ...holes) => [["+", R(0, 0, w, CAP)], ...holes.map((h) => ["-", h])];
  const counter = (w, C) => R(C.S, C.H, w - C.S, CAP - C.H);

  function eightOps(w, C, leftNotch = true, m = [C.MB0, C.MB1]) {
    // The notches sit at the middle of the bar
    const n = C.NOTCH, ym = (m[0] + m[1]) / 2;
    const ops = [["+", R(0, 0, w, CAP)],
      ["-", [[w, ym - n], [w + 1, ym - n], [w + 1, ym + n], [w, ym + n], [w - n, ym]]]];
    if (leftNotch) ops.push(["-", [[0, ym - n], [n, ym], [0, ym + n], [-1, ym + n], [-1, ym - n]]]);
    return ops.concat([["-", R(C.S, C.H, w - C.S, m[0])], ["-", R(C.S, m[1], w - C.S, CAP - C.H)]]);
  }

  const stemSideSmall = (v, l1, l2, hole, size, g) => (!hole && v[0] < g.C.S ? g.C.CS : size);
  const allSmall = (v, l1, l2, hole, size, g) => (hole ? size : g.C.CS);
  const noOuter = (v, l1, l2, hole, size) => (hole ? size : 0);

  // Digits
  def("zero", {
    uni: [0x30], width: (C) => C.WD,
    params: { slash: P(0.5, 0.2, 1, 0.01, "斜線の太さ (×縦線)") },
    draw(w, C, p) {
      // The counter of O with a slash from its bottom-left to its top-right (tells 0 from O)
      const t = p.slash * C.S;
      const dw = slantW(w - 2 * C.S, CAP - 2 * C.H, t);
      const slash = band([C.S + dw / 2, C.H], [w - C.S + dw / 2, CAP - C.H], dw);
      return boxMinus(w, C, counter(w, C)).concat([["+", slash], ["&", R(0, 0, w, CAP)]]);
    },
  });

  def("one", {
    uni: [0x31], width: (C) => C.WD,
    params: { base: P(2.3, 1.2, 3.5, 0.01, "下の台の幅 (×縦線)"), stem: P(0.6, 0, 1.5, 0.01, "縦線の位置 (台の左から ×縦線)"),
      flag: P(0.18, -0.5, 1, 0.01, "上の旗の左端 (台の左から ×縦線)") },
    draw(w, C, p) {
      const bw = p.base * C.S, o = (w - bw) / 2, x0 = o + p.stem * C.S;
      return [["+", R(x0, 0, x0 + C.S1, CAP)], ["+", R(o + p.flag * C.S, CAP - C.HB, x0 + 1, CAP)],
        ["+", R(o, 0, o + bw, C.HB)]];
    },
  });

  def("two", {
    uni: [0x32], width: (C) => C.WD,
    params: { turn: P(0.45, 0, 1.5, 0.01, "斜めに折れる高さ (中央から ×縦線)") },
    rule: (v, l1, l2, hole, size, g) => (!hole && eq(v, 0, CAP) ? g.C.CO : size),
    draw(w, C, p) {
      const yd = YM + p.turn * C.S;          // where the outer edge turns from the right stem into the diagonal
      const dw = bandW(w, yd - C.H, C.S);
      // Inner edge runs from the bottom bar at x=0 straight up into the inner edge of the right stem
      const ytop = C.H + (w - C.S) * (yd - C.H) / (w - dw);
      const xTop = (w - dw) * (ytop - C.H) / (yd - C.H) + dw;
      const diag = [[dw, C.H - 1], [xTop, ytop], [xTop - dw, ytop], [0, C.H - 1]];
      return [["+", R(0, CAP - C.H, w, CAP)], ["+", R(0, CAP - C.TERM, C.S, CAP)], ["+", R(w - C.S, yd, w, CAP)],
        ["+", diag], ["+", R(0, 0, w, C.H)], ["&", R(0, 0, w, CAP)]];
    },
  });

  def("three", {
    uni: [0x33], width: (C) => C.WD, params: { bar: BAR() },
    rule: (v, l1, l2, hole, size, g) => (!hole && (eq(v, 0, 0) || eq(v, 0, CAP)) ? g.C.CO : size),
    draw(w, C, p) {
      // The 8 with its left side cut away; both ends end in a stub with a cut corner, like the bottom of 9
      const m = barAt(C, p.bar);
      return eightOps(w, C, false, m).concat([["-", R(-1, C.H, C.S + 1, CAP - C.H)], ["-", R(-1, m[0] - 1, 0.6 * C.S, m[1] + 1)],
        ["+", R(0, 0, C.S, C.TERM)], ["+", R(0, CAP - C.TERM, C.S, CAP)]]);
    },
  });

  def("four", {
    uni: [0x34], width: (C) => C.WD,
    params: { bar: BAR("custom", "数値で指定（下の値）"), bar_y: P(130, 0, 400, 1, "横棒の下の高さ（数値で指定のとき）") },
    draw(w, C, p) {
      const sx1 = w, sx0 = sx1 - C.S, yc = p.bar === "custom" ? p.bar_y : barAt(C, p.bar)[0];
      const dw = bandW(sx0 + 1, CAP - yc - C.H, C.S);
      const xl = (y) => (sx0 + 1 - dw) * (y - (yc + C.H - 1)) / (CAP - (yc + C.H - 1));
      const top = [[xl(CAP - C.H), CAP - C.H], [w, CAP - C.H], [w, CAP], [xl(CAP), CAP]];
      return [["+", R(sx0, 0, sx1, CAP)], ["+", R(0, yc, w, yc + C.H)],
        ["+", band([dw, yc + C.H - 1], [sx0 + 1, CAP], dw)], ["+", top]];
    },
  });

  def("five", {
    uni: [0x35], width: (C) => C.WD,
    params: { bar: BAR("custom", "数値で指定（下の値）"), up: P(30, -100, 150, 1, "真ん中の横棒を上げる量（数値で指定のとき）") },
    rule(v, l1, l2, hole, size, g) {
      if (hole) return size;
      if (Math.abs(v[1] - CAP) < 0.01) return 0;   // square top corners
      if (eq(v, 0, 0)) return g.C.CO;               // cut bottom-left
      return size;
    },
    draw(w, C, p) {
      const [m0, m1] = p.bar === "custom" ? [C.MB0 + p.up, C.MB1 + p.up] : barAt(C, p.bar);
      return [["+", R(0, CAP - C.H, w, CAP)], ["+", R(0, m0, C.S, CAP)], ["+", R(0, m0, w, m1)],
        ["+", R(w - C.S, 0, w, m1)], ["+", R(0, 0, w, C.H)], ["+", R(0, 0, C.S, C.TERM)]];
    },
  });

  def("six", {
    uni: [0x36], width: (C) => C.WD, params: { bar: BAR() },
    rule: (v, l1, l2, hole, size, g) => (!hole && eq(v, g.w, CAP) ? g.C.CO : size),
    draw: (w, C, p, G) => rotate(G.draw("nine", w, { bar: flipLevel(p.bar) }), w),     // the 9 turned upside down
  });

  def("seven", {
    uni: [0x37], width: (C) => C.WD,
    params: { foot: P(0.5, 0, 2, 0.01, "足の位置 (左から ×縦線)") },
    draw(w, C, p) {
      const xb = p.foot * C.S, dw = bandW(w - xb, CAP - C.H, C.S);
      return [["+", R(0, CAP - C.H, w, CAP)], ["+", band([w, CAP - C.H + 1], [xb + dw, -1], dw)],
        ["&", R(-1, 0, w + 1, CAP)]];
    },
  });

  def("eight", { uni: [0x38], width: (C) => C.WD, params: { bar: BAR() }, draw: (w, C, p) => eightOps(w, C, true, barAt(C, p.bar)) });

  def("nine", {
    uni: [0x39], width: (C) => C.WD, params: { bar: BAR() },
    rule: (v, l1, l2, hole, size, g) => (!hole && eq(v, 0, 0) ? g.C.CO : size),
    draw(w, C, p) {
      // Bottom-left like 5: a terminal stub with a cut corner
      const [m0, m1] = barAt(C, p.bar);
      return boxMinus(w, C, R(C.S, m1, w - C.S, CAP - C.H), R(-1, C.H, w - C.S, m0))
        .concat([["+", R(0, 0, C.S, C.TERM)], ["-", R(C.S, C.H, w - C.S, m0)]]);
    },
  });

  // Letters
  function vOps(w, C, top, tip) {
    // V turned upside down: slanted legs, flat top of width `top`, and a wedge counter that runs up to
    // where the legs meet (cut flat at 0.2 stroke wide, but not above `tip`)
    const a = (w - top) / 2 / CAP;
    const th = slantW(a * CAP, CAP, C.S);
    const y1 = Math.min(tip, (w - 2 * th - 0.2 * C.S) / (2 * a));
    const cnt = [[-a + th, -1], [w + a - th, -1], [w - a * y1 - th, y1], [a * y1 + th, y1]];
    return [["+", [[0, 0], [w, 0], [w - a * CAP, CAP], [a * CAP, CAP]]], ["-", cnt]];
  }

  def("A", {
    uni: [0x41], width: (C) => C.wd(442),
    params: { top: P(150, 0, 400, 1, "てっぺんの平らな幅"), bar: BAR("custom", "数値で指定（下の値）"),
      bar_y: P(105, 0, 400, 1, "横棒の下の高さ（数値で指定のとき）") },
    draw(w, C, p) {
      const v = vOps(w, C, p.top, CAP - C.H), y = p.bar === "custom" ? p.bar_y : barAt(C, p.bar)[0];
      return v.concat([["+", R(0, y, w, y + C.H)], ["&", v[0][1]]]);
    },
    // The counter of the edited A: a triangle on the bar, its sides following the inner edges of the
    // legs. Light strokes take it up to the top bar; heavy ones keep a small counter open.
    baseHole(w, C, p) {
      const a = (w - p.top) / 2 / CAP, th = slantW(a * CAP, CAP, C.S);
      const y0 = (p.bar === "custom" ? p.bar_y : barAt(C, p.bar)[0]) + C.H, top = CAP - C.H;
      if (a <= 0 || top - y0 < C.H / 2) return null;
      const half = Math.max(20, w / 2 - th - a * y0);
      const k = half / 45.287;                  // 1 at the default settings
      const y1 = Math.min(top, y0 + half / a + 43 * k);
      return [[w / 2 - half, y0], [w / 2 + 10 * Math.min(1, k), y1], [w / 2 + half, y0]];
    },
  });

  def("B", { uni: [0x42], width: (C) => C.WD, rule: stemSideSmall, params: { bar: BAR() }, draw: (w, C, p) => eightOps(w, C, false, barAt(C, p.bar)) });

  def("C", {
    uni: [0x43], width: (C) => C.WD,
    params: { open: P(200, 0, 500, 1, "右の開きの高さ") },
    draw: (w, C, p) => boxMinus(w, C, counter(w, C), R(w - C.S - 1, YM - p.open / 2, w + 1, YM + p.open / 2)),
  });

  def("D", { uni: [0x44], width: (C) => C.WD, rule: stemSideSmall, draw: (w, C) => boxMinus(w, C, counter(w, C)) });

  def("E", {
    uni: [0x45], width: (C) => C.wd(330), rule: stemSideSmall,
    params: { mid: P(40, -50, 200, 1, "真ん中の横棒を短くする量"), bar: BAR() },
    draw(w, C, p) {
      const [m0, m1] = barAt(C, p.bar);
      return [["+", R(0, 0, C.S, CAP)], ["+", R(0, CAP - C.H, w, CAP)], ["+", R(0, m0, w - p.mid, m1)], ["+", R(0, 0, w, C.H)]];
    },
  });

  def("F", {
    uni: [0x46], width: (C) => C.wd(330), rule: stemSideSmall,
    params: { mid: P(40, -50, 200, 1, "真ん中の横棒を短くする量"), bar: BAR() },
    draw(w, C, p) {
      const [m0, m1] = barAt(C, p.bar);
      return [["+", R(0, 0, C.S, CAP)], ["+", R(0, CAP - C.H, w, CAP)], ["+", R(0, m0, w - p.mid, m1)]];
    },
  });

  def("G", {
    uni: [0x47], width: (C) => C.WD,
    params: { cut: P(0.5, 0.1, 0.9, 0.01, "内側の横棒を削る位置 (×幅)"), bar: BAR() },
    rule: (v, l1, l2, hole, size, g) => (!hole && eq(v, g.w, CAP) ? g.C.CO : size),
    // The 6 with the left part of its middle bar taken out: the rest becomes the inner bar of G
    draw(w, C, p, G) {
      const [m0, m1] = barAt(C, p.bar);
      return G.draw("six", w, { bar: p.bar }).concat([["-", R(C.S, m0 - 1, w * p.cut, m1 + 1)]]);
    },
  });

  def("H", {
    uni: [0x48], width: (C) => C.WD,
    params: { bar: BAR() },
    draw(w, C, p) { const [m0, m1] = barAt(C, p.bar); return [["+", R(0, 0, C.S, CAP)], ["+", R(w - C.S, 0, w, CAP)], ["+", R(0, m0, w, m1)]]; },
  });

  def("I", {
    uni: [0x49], width: (C, p) => p.slab * C.S,
    params: { slab: P(2.3, 1.2, 3.5, 0.01, "上下の台の幅 (×縦線)") },
    draw(w, C) {
      const x0 = (w - C.S1) / 2;
      return [["+", R(x0, 0, x0 + C.S1, CAP)], ["+", R(0, 0, w, C.HB)], ["+", R(0, CAP - C.HB, w, CAP)]];
    },
  });

  def("J", {
    uni: [0x4A], width: (C) => C.wd(340),
    params: { open: P(250, 100, 600, 1, "左の開きが始まる高さ") },
    draw: (w, C, p) => boxMinus(w, C, R(C.S, C.H, w - C.S, CAP + 1), R(-1, p.open, C.S + 1, CAP + 1)),
  });

  def("K", {
    uni: [0x4B], width: (C) => C.wd(400),
    draw(w, C) {
      // Arm and leg leave the stem from the same point, so no small wedge is left at the joint
      const dw = bandW(w - C.S, CAP - YM, C.S);
      return [["+", R(0, 0, C.S, CAP)], ["+", band([C.S + dw, YM], [w, CAP], dw)],
        ["+", band([C.S + dw, YM], [w, 0], dw)], ["&", R(-1, 0, w + 1, CAP)]];
    },
  });

  def("L", {
    uni: [0x4C], width: (C) => C.wd(330), rule: stemSideSmall,
    draw: (w, C) => [["+", R(0, 0, C.S, CAP)], ["+", R(0, 0, w, C.H)]],
  });

  function mwOps(w, C, flip, tip) {
    // M (flip=false) and W (flip=true): two stems and a pointed V reaching down to `tip`
    const dw = slantW(w / 2, CAP - tip, C.S);
    const yn = CAP - (w / 2 - dw) / (w / 2) * (CAP - tip);
    const Y = (y) => (flip ? CAP - y : y);
    const chevron = [[0, Y(CAP)], [w / 2, Y(tip)], [w, Y(CAP)], [w - dw, Y(CAP)], [w / 2, Y(yn)], [dw, Y(CAP)]];
    return [["+", R(0, 0, C.S, CAP)], ["+", R(w - C.S, 0, w, CAP)], ["+", chevron]];
  }

  def("M", {
    uni: [0x4D], width: (C) => C.wd(480), rule: noOuter,
    params: { tip: P(120, 0, 500, 1, "真ん中の V の先の高さ") },
    draw: (w, C, p) => mwOps(w, C, false, p.tip),
  });

  def("N", {
    uni: [0x4E], width: (C) => C.wd(400),
    draw(w, C) {
      const dw = bandW(w, CAP, C.S);
      return [["+", R(0, 0, C.S, CAP)], ["+", R(w - C.S, 0, w, CAP)], ["+", [[0, CAP], [dw, CAP], [w, 0], [w - dw, 0]]]];
    },
  });

  def("O", { uni: [0x4F], width: (C) => C.wd(400), draw: (w, C) => boxMinus(w, C, counter(w, C)) });

  def("P", {
    uni: [0x50], width: (C) => C.WD, rule: stemSideSmall,
    params: { bar: BAR() },
    draw(w, C, p) { const [m0, m1] = barAt(C, p.bar); return [["+", R(0, 0, C.S, CAP)], ["+", R(0, m0, w, CAP)], ["-", R(C.S, m1, w - C.S, CAP - C.H)]]; },
  });

  def("Q", {
    uni: [0x51], width: (C) => C.wd(400),
    params: { tail: P(0.66, 0.3, 1.2, 0.01, "しっぽの太さ (×縦線)"), x0: P(0.5, 0.2, 0.8, 0.01, "しっぽの始まり (×幅)"),
      y0: P(0.42, 0.2, 0.7, 0.01, "しっぽの始まりの高さ (×文字の高さ)"), over: P(0.3, 0, 1, 0.01, "右へのはみ出し (×縦線)") },
    rule(v, l1, l2, hole, size, g) {
      // The tail is a stroke end (square); the rest of the bowl is cut like O
      if (hole || (v[0] > g.w * 0.55 && v[1] < CAP * 0.45)) return 0;
      return size;
    },
    draw(w, C, p) {
      const t = p.tail * C.S, x1 = w + p.over * C.S, y0 = p.y0 * CAP, x0 = w * p.x0;
      const dw = slantW(x1 - x0, y0, t);
      const n = C.NOTCH, xl = x1 - dw;
      const yr = y0 * (x1 - w) / (x1 - x0 - dw);
      const notchBottom = [[xl - 2 * n, -1], [xl, -1], [xl, 0], [xl - n, n], [xl - 2 * n, 0]];
      const notchRight = [[w + 1, yr], [w + 1, yr + 2 * n], [w, yr + 2 * n], [w - n, yr + n], [w, yr]];
      return boxMinus(w, C, counter(w, C)).concat([["+", band([x0 + dw, y0], [x1, -1], dw)],
        ["-", notchBottom], ["-", notchRight]]);
    },
  });

  def("R", {
    uni: [0x52], width: (C) => C.WD, rule: stemSideSmall,
    params: { bar: BAR() },
    draw(w, C, p) { const m = barAt(C, p.bar); return eightOps(w, C, false, m).concat([["-", R(C.S, -1, w - C.S, m[0])]]); },
  });

  function sOps(w, C, y0 = 0, y1 = CAP, level = "center") {
    // S between y0 and y1: three bars, a stem on each side and a stub at each end
    const [m0, m1] = barAt(C, level, y0, y1);
    const stub = C.H + (C.TERM - C.H) / ((CAP - 3 * C.H) / 2) * (m0 - y0 - C.H);
    return [["+", R(0, y1 - C.H, w, y1)], ["+", R(0, m0, C.S, y1)], ["+", R(0, m0, w, m1)],
      ["+", R(w - C.S, y0, w, m1)], ["+", R(0, y0, w, y0 + C.H)], ["+", R(0, y0, C.S, y0 + stub)],
      ["+", R(w - C.S, y1 - stub, w, y1)]];
  }

  def("S", {
    uni: [0x53], width: (C) => C.WD,
    // Top-right and bottom-left cut like body corners
    rule: (v, l1, l2, hole, size, g) => (!hole && (eq(v, 0, 0) || (Math.abs(v[1] - CAP) < 0.01 && v[0] > g.C.S)) ? g.C.CO : size),
    ruleLast: true,
    params: { bar: BAR() },
    draw: (w, C, p) => sOps(w, C, 0, CAP, p.bar),
  });

  def("T", {
    uni: [0x54], width: (C) => C.WD,
    draw: (w, C) => [["+", R(0, CAP - C.H, w, CAP)], ["+", R(w / 2 - C.S / 2, 0, w / 2 + C.S / 2, CAP)]],
  });

  def("U", { uni: [0x55], width: (C) => C.WD, draw: (w, C) => boxMinus(w, C, R(C.S, C.H, w - C.S, CAP + 1)) });

  def("V", {
    uni: [0x56], width: (C) => C.wd(442),
    params: { top: P(150, 0, 400, 1, "下の平らな幅") },
    draw: (w, C, p) => flipY(vOps(w, C, p.top, CAP - C.H)),   // A turned upside down
  });

  def("W", {
    uni: [0x57], width: (C) => C.wd(480), rule: noOuter,
    params: { tip: P(120, 0, 500, 1, "真ん中の V の先の高さ") },
    draw: (w, C, p) => mwOps(w, C, true, p.tip),
  });

  def("X", {
    uni: [0x58], width: (C) => C.wd(420),
    draw(w, C) {
      const dw = bandW(w, CAP, C.S);
      return [["+", band([dw, -1], [w, CAP + 1], dw)], ["+", band([w, -1], [dw, CAP + 1], dw)], ["&", R(-1, 0, w + 1, CAP)]];
    },
  });

  def("Y", {
    uni: [0x59], width: (C) => C.wd(420),
    params: { joint: P(330, 150, 550, 1, "腕と縦線がつながる高さ") },
    draw(w, C, p) {
      const c0 = w / 2 - C.S / 2, c1 = w / 2 + C.S / 2, ym = p.joint;
      const dw = bandW(c1, CAP - ym, C.S);
      // Each arm runs on until its outer edge reaches the stem, so there is no ledge at the joint
      const yc = ym - (dw - C.S) * (CAP - ym) / (c1 - dw);
      const left = [[0, CAP + 1], [dw, CAP + 1], [c1, ym], [c1, yc], [c0, yc]];
      return [["+", left], ["+", left.map(([x, y]) => [w - x, y])], ["+", R(c0, 0, c1, ym)], ["&", R(-1, 0, w + 1, CAP)]];
    },
  });

  def("Z", {
    uni: [0x5A], width: (C) => C.WD,
    draw(w, C) {
      const dw = bandW(w, CAP - 2 * C.H, C.S);
      return [["+", R(0, CAP - C.H, w, CAP)], ["+", R(0, 0, w, C.H)], ["+", band([w, CAP - C.H + 1], [dw, C.H - 1], dw)]];
    },
  });

  // Punctuation
  def("period", { uni: [0x2E], width: (C) => C.S, draw: (w, C) => [["+", R(0, 0, C.S, C.S)]] });

  function commaOps(C) {
    // Square dot with a tail of the same width slanting down to the left
    const dw = 0.75 * C.S;
    return [["+", R(0, 0, C.S, C.S)], ["+", band([C.S, 1], [C.S - 0.45 * C.S, -130], dw)]];
  }
  def("comma", { uni: [0x2C], width: (C) => C.S, clip: false, draw: (w, C) => commaOps(C) });
  def("colon", {
    uni: [0x3A], width: (C) => C.S, params: { top: P(400, 200, 600, 1, "上の点の高さ") },
    draw: (w, C, p) => [["+", R(0, 0, C.S, C.S)], ["+", R(0, p.top, C.S, p.top + C.S)]],
  });
  def("semicolon", {
    uni: [0x3B], width: (C) => C.S, clip: false, params: { top: P(400, 200, 600, 1, "上の点の高さ") },
    draw: (w, C, p) => commaOps(C).concat([["+", R(0, p.top, C.S, p.top + C.S)]]),
  });
  def("hyphen", { uni: [0x2D], width: (C) => C.wd(240), params: { bar: BAR() },
    draw(w, C, p) { const [m0, m1] = barAt(C, p.bar); return [["+", R(0, m0, w, m1)]]; } });
  def("underscore", {
    uni: [0x5F], width: () => 400, clip: false, params: { y: P(-140, -240, 0, 1, "高さ") },
    draw: (w, C, p) => [["+", R(0, p.y, w, p.y + C.H)]],
  });
  def("exclam", {
    uni: [0x21], width: (C) => C.S, params: { gap: P(1.7, 1.1, 3, 0.01, "縦線の下の端 (×縦線)") },
    draw: (w, C, p) => [["+", R(0, 0, C.S, C.S)], ["+", R(0, p.gap * C.S, C.S, CAP)]],
  });
  def("question", {
    uni: [0x3F], width: (C) => C.wd(340), params: { bar: BAR() },
    rule(v, l1, l2, hole, size, g) {
      // The top of the hook is cut like 2; the rest is square
      return !hole && (eq(v, 0, CAP) || eq(v, g.w, CAP)) ? g.C.CO : 0;
    },
    draw(w, C, p) {
      const c0 = w / 2 - C.S / 2, c1 = w / 2 + C.S / 2, [m0, m1] = barAt(C, p.bar);
      return [["+", R(0, CAP - C.H, w, CAP)], ["+", R(0, CAP - C.TERM, C.S, CAP)], ["+", R(w - C.S, m0, w, CAP)],
        ["+", R(c0, m0, w, m1)], ["+", R(c0, C.S + 0.8 * C.H, c1, m1)], ["+", R(c0, 0, c1, C.S)]];
    },
  });
  def("quotesingle", {
    uni: [0x27], width: (C, p) => p.t * C.S, params: { t: P(0.78, 0.3, 1.5, 0.01, "太さ (×縦線)"), y: P(470, 300, 650, 1, "下の端") },
    draw: (w, C, p) => [["+", R(0, p.y, w, CAP)]],
  });
  def("quotedbl", {
    uni: [0x22], width: (C, p) => (2 * p.t + p.gap) * C.S,
    params: { t: P(0.78, 0.3, 1.5, 0.01, "太さ (×縦線)"), gap: P(0.51, 0.1, 1.5, 0.01, "間 (×縦線)"), y: P(470, 300, 650, 1, "下の端") },
    draw: (w, C, p) => [["+", R(0, p.y, p.t * C.S, CAP)], ["+", R(w - p.t * C.S, p.y, w, CAP)]],
  });

  const bracketOps = (w, C, t) => [["+", R(0, -60, w, 760)], ["-", R(t * C.S, -60 + C.H, w + 1, 760 - C.H)]];
  const BR = { t: P(0.8, 0.4, 1.5, 0.01, "縦線の太さ (×縦線)") };
  def("bracketleft", { uni: [0x5B], width: (C) => C.wd(180), clip: false, rule: allSmall, params: BR, draw: (w, C, p) => bracketOps(w, C, p.t) });
  def("bracketright", { uni: [0x5D], width: (C) => C.wd(180), clip: false, rule: allSmall, params: BR, draw: (w, C, p) => mirror(bracketOps(w, C, p.t), w) });
  def("parenleft", {
    uni: [0x28], width: (C) => C.wd(180), clip: false, params: BR,
    rule: (v, l1, l2, hole, size, g) => (v[0] < 1 ? g.C.CO : g.C.CS),
    draw: (w, C, p) => bracketOps(w, C, p.t),
  });
  def("parenright", {
    uni: [0x29], width: (C) => C.wd(180), clip: false, params: BR,
    rule: (v, l1, l2, hole, size, g) => (v[0] > g.w - 1 ? g.C.CO : g.C.CS),
    draw: (w, C, p) => mirror(bracketOps(w, C, p.t), w),
  });
  def("slash", {
    uni: [0x2F], width: (C) => C.wd(320), clip: false,
    draw(w, C) { const dw = bandW(w, 800, C.S); return [["+", band([w, 750], [dw, -50], dw)]]; },
  });
  def("backslash", {
    uni: [0x5C], width: (C) => C.wd(320), clip: false,
    draw(w, C) { const dw = bandW(w, 800, C.S); return [["+", band([dw, 750], [w, -50], dw)]]; },
  });
  def("plus", {
    uni: [0x2B], width: (C) => C.wd(400), params: { arm: P(200, 80, 350, 1, "縦の腕の長さ (中央から)"), bar: BAR() },
    draw(w, C, p) {
      const [m0, m1] = barAt(C, p.bar), cy = (m0 + m1) / 2;
      return [["+", R(0, m0, w, m1)], ["+", R(w / 2 - C.S / 2, cy - p.arm, w / 2 + C.S / 2, cy + p.arm)]];
    },
  });
  def("equal", {
    uni: [0x3D], width: (C) => C.WD, params: { gap: P(160, 60, 300, 1, "2 本の外側の中央からの距離") },
    draw: (w, C, p) => [["+", R(0, YM - p.gap, w, YM - p.gap + C.H)], ["+", R(0, YM + p.gap - C.H, w, YM + p.gap)]],
  });
  const LT = { t: P(0.83, 0.4, 1.3, 0.01, "線の太さ (×縦線)"), reach: P(200, 100, 350, 1, "上下の広がり (中央から)") };
  function lessOps(w, C, p) {
    const dw = slantW(w, p.reach, p.t * C.S);
    return [["+", band([w, YM - p.reach], [dw, YM + 1], dw)], ["+", band([dw, YM - 1], [w, YM + p.reach], dw)],
      ["&", R(0, 0, w, CAP)]];
  }
  def("less", { uni: [0x3C], width: (C) => C.wd(360), params: LT, draw: (w, C, p) => lessOps(w, C, p) });
  def("greater", { uni: [0x3E], width: (C) => C.wd(360), params: LT, draw: (w, C, p) => mirror(lessOps(w, C, p), w) });
  def("asterisk", {
    uni: [0x2A], width: (C) => C.wd(440), params: { t: P(0.86, 0.4, 1.3, 0.01, "斜めの腕の太さ (×縦線)"), bar: BAR() },
    draw(w, C, p) {
      const [m0, m1] = barAt(C, p.bar);
      const cx = w / 2, cy = (m0 + m1) / 2, r = w / 2, t = p.t * C.S;
      const h = r * Math.sin(Math.PI / 3), dx = r * Math.cos(Math.PI / 3);
      const dw = slantW(2 * dx, 2 * h, t);
      return [["+", R(cx - r, cy - C.H / 2, cx + r, cy + C.H / 2)],
        ["+", band([cx - dx + dw / 2, cy - h], [cx + dx + dw / 2, cy + h], dw)],
        ["+", band([cx + dx + dw / 2, cy - h], [cx - dx + dw / 2, cy + h], dw)]];
    },
  });
  def("numbersign", {
    uni: [0x23], width: (C) => C.wd(460),
    params: { t: P(0.83, 0.4, 1.3, 0.01, "縦線の太さ (×縦線)"), inset: P(95, 0, 200, 1, "縦線の位置 (端から)"),
      gap: P(170, 60, 320, 1, "横棒の外側の中央からの距離") },
    draw(w, C, p) {
      const t = p.t * C.S, i = p.inset;
      return [["+", R(i, 30, i + t, 670)], ["+", R(w - i - t, 30, w - i, 670)],
        ["+", R(0, YM - p.gap, w, YM - p.gap + C.H)], ["+", R(0, YM + p.gap - C.H, w, YM + p.gap)]];
    },
  });

  def("percent", {
    uni: [0x25], width: (C) => C.WD,
    params: { ring_w: P(210, 120, 300, 1, "輪の幅（116 のとき）"), ring_h: P(240, 120, 340, 1, "輪の高さ"),
      ring_t: P(0.5, 0.2, 1, 0.01, "輪の線の太さ (×縦線/横棒)"), slash: P(0.5, 0.2, 1, 0.01, "斜線の太さ (×縦線)"),
      gap: P(0.2, 0, 1, 0.01, "輪と斜線のすき間 (×縦線)"), round: P(0.5, 0, 1.5, 0.01, "輪の外の角の面取り (×外側の角)") },
    rule(v, l1, l2, hole, size, g) {
      // The rings are round; counters square; the slash ends stay square
      const { w, p, C } = g, pw = p.ring_w + (C.S - REF) * C.WF / 2, ph = p.ring_h;
      const onRing = ((Math.abs(v[0]) < 0.5 || Math.abs(v[0] - pw) < 0.5) && v[1] > CAP - ph - 0.5) ||
        ((Math.abs(v[0] - w) < 0.5 || Math.abs(v[0] - (w - pw)) < 0.5) && v[1] < ph + 0.5);
      return onRing && !hole ? C.CO * p.round : 0;
    },
    draw(w, C, p) {
      // Rings at the top-left and bottom-right; a thin slash through the middle that touches neither
      const pw = p.ring_w + (C.S - REF) * C.WF / 2, ph = p.ring_h, tv = p.ring_t * C.S, th = p.ring_t * C.H;
      const ring = (x, y) => [["+", R(x, y, x + pw, y + ph)], ["-", R(x + tv, y + th, x + pw - tv, y + ph - th)]];
      const T = p.slash * C.S, gap = p.gap * C.S, cx = w / 2;
      // Steepest slash (smallest slope k, x per y) through the centre that clears both rings by `gap`
      let k = 0.3;
      while (k < 2) {
        const dw = T * Math.hypot(1, k);
        if (cx + k * (CAP - ph - YM) - dw / 2 >= pw + gap) break;
        k += 0.01;
      }
      const dw = T * Math.hypot(1, k);
      const slash = band([cx + k * (0 - YM) + dw / 2, 0], [cx + k * (CAP - YM) + dw / 2, CAP], dw);
      return ring(0, CAP - ph).concat(ring(w - pw, 0), [["+", slash], ["&", R(0, 0, w, CAP)]]);
    },
  });

  def("dollar", {
    uni: [0x24], width: (C) => C.WD,
    params: { inset: P(0.08, 0, 0.2, 0.005, "S を上下から縮める量 (×文字の高さ)"), t: P(0.6, 0.3, 1, 0.01, "縦線の太さ (×縦線)"), bar: BAR() },
    rule(v, l1, l2, hole, size, g) {
      // Cut like S on all four corners (the stroke splits its top and bottom edges); stroke ends square
      if (hole) return size;
      const w = g.w, d = g.p.inset * CAP;
      if (eq(v, 0, d) || eq(v, w, d) || eq(v, 0, CAP - d) || eq(v, w, CAP - d)) return g.C.CO;
      return size;
    },
    draw(w, C, p) {
      const d = p.inset * CAP, t = p.t * C.S;
      return sOps(w, C, d, CAP - d, p.bar).concat([["+", R(w / 2 - t / 2, 0, w / 2 + t / 2, d + 1)],
        ["+", R(w / 2 - t / 2, CAP - d - 1, w / 2 + t / 2, CAP)]]);
    },
  });

  // &: an 8 with a k on its right. The upper arm has a flat top at the waist, the lower leg runs to the
  // bottom right, and V notches sit between the arm and the 8 and at the bottom. Sizes follow the stroke.
  def("ampersand", {
    uni: [0x26],
    width: (C) => C.WD + 172 * C.S / 145,
    rule(v, l1, l2, hole, size, g) {
      // The 8 part is chamfered like 8 (its counters too); the k part keeps sharp corners
      if (hole) return g.C.CI;
      return v[0] > g.C.WD + 0.5 ? 0 : size;
    },
    draw(w, C) {
      const w8 = C.WD, u = C.S / 145, X = (d) => w8 + d * u;
      const arm = [[X(-95), 0], [X(-27), 88 * u], [X(32), 0], [X(161), 0], [X(45), 183], [X(172), YM],
        [X(24), YM], [X(-15), YM - 58 * u], [X(-50), YM], [X(-124), YM], [X(-124), 0]];
      const notchTop = [[X(-50), YM], [X(-15), YM - 58 * u], [X(24), YM]];
      const notchBottom = [[X(-95), -1], [X(32), -1], [X(32), 0], [X(-27), 88 * u], [X(-95), 0]];
      return eightOps(w8, C).concat([["+", arm], ["-", notchTop], ["-", notchBottom]]);
    },
  });

  def("space", { uni: [0x20], width: () => 0, draw: () => [] });

  // Default chamfer classes (the global rule); each glyph can switch them in its settings
  const PLAIN_COUNTERS = new Set("zero four six eight nine A B D O P Q R".split(" "));
  const NO_CHAMFER = new Set(("A E F H I K L M N T V W X Y Z one four seven bracketleft bracketright numbersign plus equal " +
    "less greater slash backslash asterisk hyphen underscore period comma colon semicolon exclam quotesingle quotedbl").split(" "));

  const LABEL = {
    zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9",
    period: ".", comma: ",", colon: ":", semicolon: ";", hyphen: "-", underscore: "_", exclam: "!", question: "?",
    quotesingle: "'", quotedbl: "\"", bracketleft: "[", bracketright: "]", parenleft: "(", parenright: ")",
    slash: "/", backslash: "\\", plus: "+", equal: "=", less: "<", greater: ">", asterisk: "*", numbersign: "#",
    percent: "%", dollar: "$", ampersand: "&", space: "␣",
  };
  const labelOf = (n) => LABEL[n] || n;

  // ---- Boolean ops and outline post-processing ----
  function build(ops, start = []) {
    let acc = start;
    for (const [k, poly] of ops) {
      if (Math.abs(area(poly)) < 1e-6) continue;      // e.g. a counter squeezed to nothing by a bar level
      const g = [[poly.map((p) => [p[0], p[1]])]];
      if (k === "+") acc = PC.union(acc, g);
      else if (k === "-") acc = acc.length ? PC.difference(acc, g) : acc;
      else acc = acc.length ? PC.intersection(acc, g) : acc;
    }
    return acc;
  }

  function clean(pts) {
    // Drop duplicate and collinear points
    pts = pts.map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]);
    let changed = true;
    while (changed && pts.length > 3) {
      changed = false;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[(i - 1 + pts.length) % pts.length], b = pts[i], c = pts[(i + 1) % pts.length];
        const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
        const la = Math.hypot(b[0] - a[0], b[1] - a[1]), lc = Math.hypot(c[0] - b[0], c[1] - b[1]);
        // Collinear: the turn at b is below ~0.01 degree (float noise from the boolean ops)
        if (la < 1e-6 || lc < 1e-6 || Math.abs(cross) < 1e-4 * la * lc) { pts.splice(i, 1); changed = true; break; }
      }
    }
    return pts;
  }

  const area = (pts) => {
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i - 1 + pts.length) % pts.length], b = pts[i];
      s += a[0] * b[1] - b[0] * a[1];
    }
    return s / 2;
  };

  function contoursOf(mp) {
    // polygon-clipping MultiPolygon -> [{pts, hole}], rings without the closing point
    const out = [];
    for (const poly of mp) {
      poly.forEach((ring, i) => {
        const pts = clean(ring.slice(0, -1));
        if (pts.length >= 3) out.push({ pts, hole: i > 0 });
      });
    }
    return out;
  }

  // A corner override: {x, y, hole, mode: none|body|small|counter|value, value}; x is stored as a share of
  // the glyph width so it survives width changes, and is applied to the nearest matching corner
  const MATCH_TOL = 45;
  function overrideSize(o, C) {
    if (o.mode === "none") return 0;
    if (o.mode === "body") return C.CO;
    if (o.mode === "small") return C.CS;
    if (o.mode === "counter") return C.CI;
    return Math.max(0, +o.value || 0);
  }

  function analyse(contours, g, rule, overrides, baseAuto) {
    // Corner analysis: which corners can be cut, their automatic size and the overrides that hit them
    const { C } = g;
    const corners = [];
    contours.forEach((c, ci) => {
      const pts = area(c.pts) > 0 ? c.pts : c.pts.slice().reverse();   // counter-clockwise around its own region
      c.ccw = pts;
      const n = pts.length;
      c.info = [];
      for (let i = 0; i < n; i++) {
        const p = pts[(i - 1 + n) % n], v = pts[i], q = pts[(i + 1) % n];
        const e1 = [v[0] - p[0], v[1] - p[1]], e2 = [q[0] - v[0], q[1] - v[1]];
        const l1 = Math.hypot(...e1), l2 = Math.hypot(...e2);
        const cross = e1[0] * e2[1] - e1[1] * e2[0], dot = e1[0] * e2[0] + e1[1] * e2[1];
        const interior = 180 - Math.atan2(cross, dot) * 180 / Math.PI;
        const info = { x: v[0], y: v[1], hole: c.hole, ci, i, candidate: cross > 0 && interior <= C.MAX_ANGLE, auto: 0, size: 0, override: null };
        if (info.candidate) {
          let size;
          const base = baseAuto && baseAuto(v, c.hole);
          if (base !== undefined && base !== null) size = base;        // same corner as without the stencil cuts
          else {
            // A corner made by a stencil cut is a stroke end: small (but the glyph's rules still apply)
            size = baseAuto ? (c.hole ? C.CI : C.CS) : (c.hole ? C.CI : (Math.min(l1, l2) > C.LONG ? C.CO : C.CS));
            if (rule) size = rule(v, l1, l2, c.hole, size, g);
          }
          info.auto = Math.max(0, size);
          info.size = info.auto;
          corners.push(info);
        }
        c.info.push(info);
      }
    });
    // Each override goes to its nearest corner (same kind: ink / counter); a corner takes the nearest override
    const unmatched = [];
    const w = g.w || 1;
    (overrides || []).forEach((o, oi) => {
      let best = null, bd = MATCH_TOL;
      for (const k of corners) {
        if (!!k.hole !== !!o.hole) continue;
        const d = Math.hypot(k.x - o.x * w, k.y - o.y);
        if (d < bd) { bd = d; best = k; }
      }
      if (!best) { unmatched.push(oi); return; }
      if (!best.override || bd < best.overrideDist) { best.override = oi; best.overrideDist = bd; }
    });
    for (const k of corners) {
      if (k.override !== null) k.size = overrideSize(overrides[k.override], C);
    }
    return { corners, unmatched };
  }

  // Edits of the outline before chamfering: {t: "move"|"del"|"add", c: {x, y, hole}, to: [x, y]}.
  // c locates the vertex (x as a share of the glyph width, like corner overrides); "add" inserts a new
  // vertex right after it. Applied in order; returns the indices of edits that found no vertex.
  function applyEdits(cs, edits, w) {
    const lost = [];
    (edits || []).forEach((e, ei) => {
      let best = null, bd = MATCH_TOL;
      cs.forEach((c, ci) => {
        if (!!c.hole !== !!e.c.hole) return;
        c.pts.forEach((v, i) => {
          const d = Math.hypot(v[0] - e.c.x * w, v[1] - e.c.y);
          if (d < bd) { bd = d; best = [ci, i]; }
        });
      });
      if (!best) { lost.push(ei); return; }
      const pts = cs[best[0]].pts;
      if (e.t === "move") { const v = pts[best[1]]; v[0] = +e.to[0]; v[1] = +e.to[1]; }   // in place: keeps v.from
      else if (e.t === "del") { if (pts.length > 3) pts.splice(best[1], 1); else lost.push(ei); }
      else if (e.t === "add") pts.splice(best[1] + 1, 0, [+e.to[0], +e.to[1]]);
    });
    return lost;
  }

  // ---- Default vertex edits (defaults.js) at any setting ----
  // They were made at the default settings. There the edited outline is stored together with the rule
  // corner each point came from; at other settings every point moves along with its corner, so the
  // adjustments follow the stroke, the widths and the bar heights.
  const refCache = {};
  function baseReference(name) {
    if (refCache[name]) return refCache[name];
    const st = defaultState(), C = makeCtx(st.global), d = DEFS[name], p = glyphParams(st, name), w = d.width(C, p);
    const G = { draw: (other, ww, over) => DEFS[other].draw(ww, C, Object.assign(glyphParams(st, other), over || {}), G) };
    const ops = d.draw(w, C, p, G);
    const raw = contoursOf(build(d.clip ? ops.concat([["&", R(-500, 0, w + 500, CAP)]]) : ops));
    const edited = raw.map((c) => ({ hole: c.hole, pts: c.pts.map((v, i) => Object.assign(v.slice(), { from: i })) }));
    applyEdits(edited, BASE[name].edits, w);
    const hole = d.baseHole && d.baseHole(w, C, p);
    return (refCache[name] = { w, raw, edited, hole });
  }

  // The rule outline cs with the default edits of the glyph, or null when it has other corners than at
  // the default settings (the plain rule shape is used then)
  function applyBaseEdits(name, cs, w, C, p) {
    const ref = baseReference(name);
    // A glyph can bring its own counter (baseHole): only the outside follows the rule corners then
    const hole = ref.hole && DEFS[name].baseHole(w, C, p);
    if (ref.hole && !hole) return null;
    if (hole) cs = cs.filter((c) => !c.hole);
    if (cs.length !== ref.raw.filter((c) => !hole || !c.hole).length) return null;
    const sx = ref.w ? w / ref.w : 1, used = new Set(), out = [];
    for (let ci = 0; ci < ref.raw.length; ci++) {
      const a = ref.raw[ci], n = a.pts.length;
      if (hole && a.hole) {
        out.push({ pts: ref.edited[ci].pts.map((v, i) => [v[0] + hole[i][0] - ref.hole[i][0], v[1] + hole[i][1] - ref.hole[i][1]]), hole: true });
        continue;
      }
      // Nearest contour of the same kind, and the starting point that lines the corners up best
      let best = null;
      cs.forEach((c, k) => {
        if (used.has(k) || !!c.hole !== !!a.hole || c.pts.length !== n) return;
        for (let s = 0; s < n; s++) {
          let sum = 0;
          for (let i = 0; i < n; i++) { const q = c.pts[(i + s) % n]; sum += (q[0] - a.pts[i][0] * sx) ** 2 + (q[1] - a.pts[i][1]) ** 2; }
          if (!best || sum < best.sum) best = { sum, k, s };
        }
      });
      if (!best) return null;
      used.add(best.k);
      const c = cs[best.k], e = ref.edited[ci].pts, m = e.length;
      const shift = e.map((v) => {
        if (v.from === undefined) return null;
        const q = c.pts[(v.from + best.s) % n], o = a.pts[v.from];
        return [q[0] - o[0], q[1] - o[1]];
      });
      const pts = e.map((v, i) => {
        let d = shift[i];
        if (!d) {
          // An added point: between the shifts of the corners around it, by distance along the outline
          let l0 = 0, l1 = 0, j = i, k = i;
          const len = (x, y) => Math.hypot(e[x][0] - e[y][0], e[x][1] - e[y][1]);
          do { const q = (j - 1 + m) % m; l0 += len(j, q); j = q; } while (!shift[j] && j !== i);
          do { const q = (k + 1) % m; l1 += len(k, q); k = q; } while (!shift[k] && k !== i);
          const u = l0 + l1 > 0 ? l0 / (l0 + l1) : 0, A = shift[j] || [0, 0], B = shift[k] || [0, 0];
          d = [A[0] + (B[0] - A[0]) * u, A[1] + (B[1] - A[1]) * u];
        }
        return [v[0] + d[0], v[1] + d[1]];
      });
      out.push({ pts, hole: a.hole });
    }
    return out;
  }

  function chamfer(c, C) {
    // Uses c.ccw and c.info. Returns [[point, radius]] (counter-clockwise around its own region).
    // Both ends of a cut get CURVE; other corners get CURVE_TIP when they stick out of the ink
    // and CURVE_INNER when they point into it (for a counter that is the other way round)
    const pts = c.ccw, n = pts.length;
    const lens = pts.map((v, i) => Math.hypot(v[0] - pts[(i - 1 + n) % n][0], v[1] - pts[(i - 1 + n) % n][1]));
    const d = c.info.map((k) => (k.candidate ? k.size : 0));
    // The cuts at the two ends of an edge may take up to 90% of it together
    for (let i = 0; i < n; i++) {
      const a = (i - 1 + n) % n, b = i, total = d[a] + d[b];
      if (total > 0.9 * lens[i]) { const k = 0.9 * lens[i] / total; d[a] *= k; d[b] *= k; }
    }
    c.info.forEach((k, i) => { k.applied = d[i]; });
    const out = [];
    for (let i = 0; i < n; i++) {
      const p = pts[(i - 1 + n) % n], v = pts[i], q = pts[(i + 1) % n];
      if (d[i] <= 0.5) {
        const cross = (v[0] - p[0]) * (q[1] - v[1]) - (v[1] - p[1]) * (q[0] - v[0]);
        const inkOut = (cross > 0) !== !!c.hole;            // a corner of the ink sticking out
        out.push([v, inkOut ? C.CURVE_TIP : C.CURVE_INNER]);
        continue;
      }
      const l1 = lens[i], l2 = lens[(i + 1) % n];
      out.push([[v[0] - (v[0] - p[0]) / l1 * d[i], v[1] - (v[1] - p[1]) / l1 * d[i]], C.CURVE]);
      out.push([[v[0] + (q[0] - v[0]) / l2 * d[i], v[1] + (q[1] - v[1]) / l2 * d[i]], C.CURVE]);
    }
    return out;
  }

  function fillet(pts) {
    // [[point, radius]] -> segments; a corner with radius > 0 gets a circular arc of that radius.
    // ["L", p] or ["C", c1, c2, p]; the contour starts at the last segment's end
    const n = pts.length, segs = [];
    for (let i = 0; i < n; i++) {
      const [v, rad] = pts[i];
      if (!(rad > 0)) { segs.push(["L", v]); continue; }
      const p = pts[(i - 1 + n) % n][0], q = pts[(i + 1) % n][0];
      const l1 = Math.hypot(v[0] - p[0], v[1] - p[1]), l2 = Math.hypot(q[0] - v[0], q[1] - v[1]);
      const u1 = [(v[0] - p[0]) / l1, (v[1] - p[1]) / l1], u2 = [(q[0] - v[0]) / l2, (q[1] - v[1]) / l2];
      const turn = Math.acos(Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1])));
      if (turn < 1e-3) { segs.push(["L", v]); continue; }
      const t = Math.min(rad * Math.tan(turn / 2), 0.45 * l1, 0.45 * l2);
      const r = t / Math.tan(turn / 2), h = 4 / 3 * Math.tan(turn / 4) * r;
      const a = [v[0] - u1[0] * t, v[1] - u1[1] * t], b = [v[0] + u2[0] * t, v[1] + u2[1] * t];
      segs.push(["L", a]);
      segs.push(["C", [a[0] + u1[0] * h, a[1] + u1[1] * h], [b[0] - u2[0] * h, b[1] - u2[1] * h], b]);
    }
    return segs;
  }

  // ---- State ----
  function defaultState() {
    return {
      format: "mechmodel-editor", version: 1,
      font: { family: "MECHMODEL", style: "Regular", version: "1.100" },
      global: globalDefaults(),
      spacing: { mode: "proportional", mono_width: 600, kern_strength: 1, kern_max: 1, kern_min_gap: 0.3, kern_in_mono: 0, fit: "ink", fit_digits: 0 },
      glyphs: {},      // name -> {params:{}, width, lsb, rsb, noChamfer, plainCounters, corners:[]}
      // [{l, r, v, auto, adj}] (characters); starts with the common letter and symbol pairs, all automatic
      kerning: KERN_PAIRS.map((p) => ({ l: p[0], r: p[1], v: 0, auto: true })),
      kernDefaults: 1,  // the common pairs were added (older saves get them once on load)
      rev: 3,           // 2: & is one built-in shape (the old "style" choice and its vertex edits are gone)
                        // 3: glyph settings are relative to the default adjustments (defaults.js)
    };
  }

  function glyphParams(state, name) {
    const d = DEFS[name], gs = (state.glyphs[name] || {}).params || {}, p = {};
    for (const k in d.params) p[k] = gs[k] !== undefined ? gs[k] : d.params[k].def;
    return p;
  }

  // Settings a glyph is built with: the default adjustments plus the user's own.
  // noBaseEdits: the glyph starts from the plain rule shape (old saves with other vertex edits)
  const BASE_METRICS = ["lsb", "rsb", "offX", "offY"];
  // Horizontal adjustments scale with the stroke, like the side bearings themselves
  function baseMetric(state, name, k) {
    const s = state.global && k !== "offY" ? +state.global.stroke / GLOBAL_PARAMS[0].def : 1;
    return (+BASE[name][k] || 0) * s;
  }
  const baseEdits = (gs, name) => (!gs.noBaseEdits && BASE[name] && BASE[name].edits) || [];
  function glyphSettings(state, name) {
    const own = state.glyphs[name] || {};
    if (!BASE[name]) return own;
    const m = Object.assign({}, own);
    for (const k of BASE_METRICS) m[k] = (+own[k] || 0) + baseMetric(state, name, k);
    return m;
  }

  // Convert the glyph settings of a save from before rev 3 (absolute values), keeping every shape as it was
  function toRelative(st) {
    for (const name in BASE) {
      const own = st.glyphs[name] = st.glyphs[name] || {}, base = BASE[name];
      for (const k of BASE_METRICS) {
        const v = Math.round(((+own[k] || 0) - baseMetric(st, name, k)) * 100) / 100;
        if (v) own[k] = v; else delete own[k];
      }
      if (base.edits) {
        const e = own.edits || [], n = base.edits.length;
        if (JSON.stringify(e.slice(0, n)) === JSON.stringify(base.edits)) own.edits = e.slice(n);
        else own.noBaseEdits = true;
        if (own.edits && !own.edits.length) delete own.edits;
      }
      if (!Object.keys(own).length) delete st.glyphs[name];
    }
    // The default tail of Q was 0.65
    const q = st.glyphs.Q = st.glyphs.Q || {};
    q.params = Object.assign({ tail: 0.65 }, q.params);
    if (q.params.tail === DEFS.Q.params.tail.def) delete q.params.tail;
    if (!Object.keys(q.params).length) delete q.params;
    if (!Object.keys(q).length) delete st.glyphs.Q;
    return st;
  }

  function flagOf(state, name, flag) {
    const v = glyphSettings(state, name)[flag];
    if (v !== undefined && v !== null) return v;
    return flag === "noChamfer" ? NO_CHAMFER.has(name) : PLAIN_COUNTERS.has(name);
  }

  function ruleOf(state, name) {
    const d = DEFS[name];
    const plain = flagOf(state, name, "plainCounters"), none = flagOf(state, name, "noChamfer");
    return (v, l1, l2, hole, size, g) => {
      if (d.rule && !d.ruleLast) size = d.rule(v, l1, l2, hole, size, g);
      if (plain && hole) size = 0;
      if (none) size = 0;
      if (d.rule && d.ruleLast) size = d.rule(v, l1, l2, hole, size, g);
      return size;
    };
  }

  // Bars added to a glyph: {type: "h", level, y, x0, x1} / {type: "v", x, y0, y1}.
  // Their thickness follows the rules (horizontal bar / stem); x1 = null means the glyph width.
  function barOps(bars, w, C) {
    const out = [];
    for (const b of bars || []) {
      if (b.type === "h") {
        const [y0, y1] = b.level === "custom" ? [+b.y, +b.y + C.H] : barAt(C, b.level || "center");
        const x0 = +(b.x0 || 0), x1 = b.x1 === null || b.x1 === undefined || b.x1 === "" ? w : +b.x1;
        if (x1 > x0) out.push(["+", R(x0, y0, x1, y1)]);
      } else {
        const x = +(b.x || 0), y0 = +(b.y0 || 0), y1 = b.y1 === null || b.y1 === undefined || b.y1 === "" ? CAP : +b.y1;
        if (y1 > y0) out.push(["+", R(x, y0, x + C.S, y1)]);
      }
    }
    return out;
  }

  // Stencil lines: a gap cut through the glyph. {x, y, angle, len, gap}: a line through (x, y),
  // tilted `angle` degrees from vertical (90 = horizontal); len = null cuts all the way through;
  // gap = null uses the global gap.
  function stencilBand(st, C) {
    const a = (+st.angle || 0) * Math.PI / 180;
    const L = st.len === null || st.len === undefined || st.len === "" ? 3000 : +st.len;
    const g = st.gap === null || st.gap === undefined || st.gap === "" ? C.GAP : +st.gap;
    const dx = Math.sin(a), dy = Math.cos(a), nx = Math.cos(a), ny = -Math.sin(a);
    const x = +st.x || 0, y = st.y === null || st.y === undefined || st.y === "" ? YM : +st.y;
    const P = (u, v) => [x + dx * u + nx * v, y + dy * u + ny * v];
    return [P(-L / 2, -g / 2), P(-L / 2, g / 2), P(L / 2, g / 2), P(L / 2, -g / 2)];
  }
  function stencilOps(list, C) {
    return (list || []).filter((st) => (st.gap === null || st.gap === undefined || st.gap === "" ? C.GAP : +st.gap) > 0)
      .map((st) => ["-", stencilBand(st, C)]);
  }

  // A vertical stencil line through the middle of counter h, just long enough to cut the ink above and below
  function holeCut(h, cs) {
    const xs = h.pts.map((p) => p[0]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    // Where the vertical line x = cx crosses the outline: ink lies between pairs of crossings
    const ys = [];
    for (const c of cs) {
      const n = c.pts.length;
      for (let i = 0; i < n; i++) {
        const a = c.pts[i], b = c.pts[(i + 1) % n];
        if ((a[0] > cx) !== (b[0] > cx)) ys.push(a[1] + (cx - a[0]) * (b[1] - a[1]) / (b[0] - a[0]));
      }
    }
    ys.sort((p, q) => p - q);
    const hy = h.pts.map((p) => p[1]), mid = (Math.min(...hy) + Math.max(...hy)) / 2;
    // The gap that contains the middle of the counter, and the ink intervals on both sides of it
    for (let i = 1; i + 2 < ys.length; i += 2) {
      if (ys[i] <= mid && mid <= ys[i + 1] && i - 1 >= 0) {
        const y0 = ys[i - 1] - 2, y1 = ys[i + 2] + 2;
        return { x: cx, y: (y0 + y1) / 2, angle: 0, len: y1 - y0, gap: null, auto: true };
      }
    }
    return null;
  }

  // ---- Building ----
  function buildGlyph(state, name, C) {
    C = C || makeCtx(state.global);
    const d = DEFS[name], gs = glyphSettings(state, name), p = glyphParams(state, name);
    let w = Math.max(0, d.width(C, p) + (+gs.width || 0));
    const res = { name, w, contours: [], corners: [], unmatched: [], raw: [], lostEdits: [], error: null };
    if (gs.fixed) {
      // Fixed outline: drawn by hand, no rules
      res.w = w = +gs.fixed.w;
      res.fixed = true;
      res.contours = gs.fixed.contours.map((segs) => segs.map((s) => [s[0], ...s.slice(1).map((q) => [+q[0], +q[1]])]));
    }
    const G = { draw: (other, ww, over) => DEFS[other].draw(ww, C, Object.assign(glyphParams(state, other), over || {}), G) };
    const g = { name, C, p, w };
    const clip = (o) => (d.clip && o.length ? o.concat([["&", R(-500, 0, w + 500, CAP)]]) : o);
    if (!gs.fixed) try {
      const drawOps = d.draw(w, C, p, G), bars = barOps(gs.bars, w, C);
      const based = baseEdits(gs, name).length ? applyBaseEdits(name, contoursOf(build(clip(drawOps))), w, C, p) : null;
      // Outline of the glyph shape plus the added bars, minus the stencil cuts
      const outline = (cuts) => {
        if (!based) return contoursOf(build(clip(drawOps.concat(bars, cuts))));
        if (!bars.length && !cuts.length) return based.map((c) => ({ hole: c.hole, pts: c.pts.map((v) => v.slice()) }));
        const rings = (hole) => based.filter((c) => c.hole === hole).map((c) => [c.pts]);
        let mp = PC.union(rings(false));
        if (rings(true).length) mp = PC.difference(mp, rings(true));
        if (bars.length) mp = PC.union(mp, build(clip(bars)));
        return contoursOf(build(cuts, mp));
      };
      const rule = ruleOf(state, name);
      let baseAuto = null;
      // Stencil lines: the glyph's own, plus the global one (glyphs with a counter, unless switched off)
      const own = gs.stencils || [];
      const wantAuto = C.SAUTO && gs.stencilAuto !== false && name !== "space";
      let bcs = own.length || wantAuto ? outline([]) : null;
      const auto = wantAuto && (gs.stencilAuto === true || bcs.some((c) => c.hole));
      res.stencilAuto = auto;
      res.stencilLines = own.concat(auto ? [{ x: w * C.SPOS, y: null, angle: 0, len: null, gap: null, auto: true }] : []);
      const cuts = stencilOps(res.stencilLines, C);
      if (cuts.length) {
        // Stencil cuts must not change how the corners are classified: take the automatic sizes from
        // the outline without the cuts, and look them up by position
        applyEdits(bcs, gs.edits, w || 1);
        const ban = analyse(bcs, g, rule, []);
        const map = new Map(ban.corners.map((k) => [`${Math.round(k.x * 10)},${Math.round(k.y * 10)},${k.hole ? 1 : 0}`, k.auto]));
        baseAuto = (v, hole) => map.get(`${Math.round(v[0] * 10)},${Math.round(v[1] * 10)},${hole ? 1 : 0}`);
      }
      let cs = cuts.length ? outline(cuts) : bcs || outline([]);
      if (auto) {
        // A counter the middle line misses gets a short vertical cut through the ink just above and below it
        for (let pass = 0; pass < 2 && cs.some((c) => c.hole); pass++) {
          const extra = cs.filter((c) => c.hole).map((h) => holeCut(h, cs)).filter(Boolean);
          if (!extra.length) break;
          res.stencilLines = res.stencilLines.concat(extra);
          cs = outline(stencilOps(res.stencilLines, C));
        }
      }
      res.holesLeft = res.stencilLines && res.stencilLines.length ? cs.filter((c) => c.hole).length : 0;
      res.lostEdits = applyEdits(cs, gs.edits, w || 1);
      const an = analyse(cs, g, rule, gs.corners, baseAuto);
      res.corners = an.corners;
      res.unmatched = an.unmatched;
      res.raw = cs.map((c) => ({ pts: c.pts, hole: c.hole }));
      for (const c of cs) {
        let pts = chamfer(c, C);
        if (c.hole) pts = pts.reverse();      // outer counter-clockwise, counters clockwise (CFF)
        res.contours.push(fillet(pts));
      }
    } catch (e) {
      res.error = String(e && e.message || e);
    }
    // Whole-glyph scale (from the shape's left edge and the baseline); the advance follows the scaled width
    res.sc = name === "space" ? 1 : (+gs.scale || 100) / 100;
    // Left and right ends of the side bearings: the shape box (0..w), or the outline's real extent
    res.ix0 = 0; res.ix1 = w;
    const digit = /^(zero|one|two|three|four|five|six|seven|eight|nine)$/.test(name);
    if (name !== "space" && state.spacing.fit !== "box" && (!digit || +state.spacing.fit_digits)) {
      const ink = inkRange(res.contours);
      if (ink) { res.ix0 = ink[0]; res.ix1 = ink[1]; }
    }
    const ws = (res.ix1 - res.ix0) * res.sc;
    // Metrics
    if (name === "space") {
      res.adv = Math.round(+state.global.space + (+gs.width || 0));
      res.dx = 0;
    } else if (state.spacing.mode === "mono") {
      res.adv = Math.round(+state.spacing.mono_width);
      res.dx = (res.adv - ws) / 2 + ((+gs.lsb || 0) - (+gs.rsb || 0)) / 2 - res.ix0 * res.sc;
    } else {
      res.lsb = C.SB + (+gs.lsb || 0);
      res.rsb = C.SB + (+gs.rsb || 0);
      res.adv = Math.round(ws + res.lsb + res.rsb);
      res.dx = res.lsb - res.ix0 * res.sc;
    }
    // Whole-glyph shift: x moves the shape inside its advance (the advance stays), y moves it up/down
    res.dy = 0;
    res.dx0 = res.dx;                    // where the shape box sits before the shift (for the guides)
    if (name !== "space") { res.dx += +gs.offX || 0; res.dy = +gs.offY || 0; }
    return res;
  }

  function buildAll(state) {
    const C = makeCtx(state.global);
    const out = {};
    for (const n of ORDER) out[n] = buildGlyph(state, n, C);
    return out;
  }

  // Character -> glyph name (lowercase letters show the capitals)
  function glyphForChar(ch) {
    const cp = ch.codePointAt(0);
    for (const n of ORDER) if (DEFS[n].uni.includes(cp)) return n;
    if (cp >= 0x61 && cp <= 0x7A) return String.fromCharCode(cp - 32);
    return null;
  }

  function unicodesOf(name) {
    const u = DEFS[name].uni.slice();
    if (/^[A-Z]$/.test(name)) u.push(name.charCodeAt(0) + 32);
    return u;
  }

  // Import params.json of the Python build
  function fromPythonParams(pj) {
    const st = defaultState();
    for (const k in pj) if (k in st.global) st.global[k] = pj[k];
    if (pj.crossbar_y !== undefined) st.glyphs.four = { params: { bar_y: pj.crossbar_y } };
    if (pj.a_crossbar_y !== undefined) st.glyphs.A = { params: { bar_y: pj.a_crossbar_y } };
    return toRelative(st);
  }

  // Leftmost and rightmost x of the drawn outline (curves sampled), or null when there is no ink
  function inkRange(contours) {
    let a = Infinity, b = -Infinity;
    for (const segs of contours || []) {
      let cur = segs[segs.length - 1][segs[segs.length - 1].length - 1];
      for (const s of segs) {
        if (s[0] === "L") { a = Math.min(a, s[1][0]); b = Math.max(b, s[1][0]); }
        else for (let t = 1; t <= 8; t++) {
          const u = t / 8, v = 1 - u, x = v * v * v * cur[0] + 3 * v * v * u * s[1][0] + 3 * v * u * u * s[2][0] + u * u * u * s[3][0];
          a = Math.min(a, x); b = Math.max(b, x);
        }
        cur = s[s.length - 1];
      }
    }
    return a < b ? [a, b] : null;
  }

  // Common kerning pairs (letters and symbols only; digits keep their fixed width)
  const KERN_PAIRS = [
    "AV", "AW", "AY", "AT", "AC", "AG", "AO", "AQ", "AU", "A'", "A\"",
    "VA", "WA", "YA", "TA", "FA", "PA", "KO", "KC",
    "LT", "LV", "LW", "LY", "LO", "LU", "L'", "L\"", "RT", "RV", "RW", "RY",
    "TO", "TC", "TG", "TQ", "VO", "VC", "VG", "WO", "YO", "YC",
    "OV", "OW", "OY", "OT", "OA", "OX", "CA", "DA", "DV", "DY", "DW",
    "T.", "T,", "T:", "T;", "T-", "V.", "V,", "V:", "V-", "W.", "W,", "Y.", "Y,", "Y:", "Y-", "F.", "F,", "P.", "P,",
    "'A", "\"A"];

  // ---- Automatic kerning ----
  const KY0 = -250, KY1 = 950, KSTEP = 10;
  // Left and right ink edge of a built glyph for each height row, in font coordinates (shape placed in its advance)
  function profileOf(g) {
    if (g._prof) return g._prof;
    const sc = g.sc || 1, dx = g.dx, dy = g.dy || 0;
    const polys = (g.error ? [] : g.contours).map((segs) => {
      const pts = [];
      let cur = segs[segs.length - 1][segs[segs.length - 1].length - 1];
      for (const s of segs) {
        if (s[0] === "L") pts.push(s[1]);
        else for (let t = 1; t <= 8; t++) {
          const u = t / 8, v = 1 - u;
          pts.push([0, 1].map((k) => v * v * v * cur[k] + 3 * v * v * u * s[1][k] + 3 * v * u * u * s[2][k] + u * u * u * s[3][k]));
        }
        cur = s[s.length - 1];
      }
      return pts.map((p) => [p[0] * sc + dx, p[1] * sc + dy]);
    });
    const n = Math.round((KY1 - KY0) / KSTEP) + 1, L = new Array(n).fill(null), R = new Array(n).fill(null);
    for (let i = 0; i < n; i++) {
      const y = KY0 + i * KSTEP + 0.5;
      for (const pts of polys) for (let j = 0; j < pts.length; j++) {
        const a = pts[j], b = pts[(j + 1) % pts.length];
        if ((a[1] > y) === (b[1] > y)) continue;
        const x = a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]);
        if (L[i] === null || x < L[i]) L[i] = x;
        if (R[i] === null || x > R[i]) R[i] = x;
      }
    }
    return (g._prof = { L, R });
  }
  // Gaps between glyph a and glyph b (b placed right after a's advance), one per row where both have ink
  function pairGaps(ga, gb) {
    const pa = profileOf(ga), pb = profileOf(gb), out = [];
    for (let i = 0; i < pa.R.length; i++) if (pa.R[i] !== null && pb.L[i] !== null) out.push(ga.adv - pa.R[i] + pb.L[i]);
    return out;
  }
  // Smallest horizontal gap between a and b, comparing each row of b with the rows of a within +-r rows
  function closest(ga, gb, r) {
    const pa = profileOf(ga), pb = profileOf(gb);
    let m = Infinity;
    for (let i = 0; i < pb.L.length; i++) {
      if (pb.L[i] === null) continue;
      for (let j = Math.max(0, i - r); j <= Math.min(pa.R.length - 1, i + r); j++)
        if (pa.R[j] !== null) m = Math.min(m, ga.adv - pa.R[j] + pb.L[i]);
    }
    return m;
  }
  // How open a pair looks: a soft minimum of the row gaps (the closest parts count most)
  function openness(gaps, T) {
    let m = 0;
    for (const v of gaps) m += Math.exp(-v / T);
    return -T * Math.log(m / gaps.length);
  }
  // Kerning value for a pair. Each glyph's side bearings were set for sitting next to straight stems (H),
  // so the pair should look as open as "a next to H" plus "H next to b" minus "H next to H".
  // The closest point is never allowed nearer than minGap x the H-H gap.
  function autoKern(built, a, b, opt = {}) {
    const ga = built[a], gb = built[b], H = built.H;
    if (!ga || !gb || !H || ga.error || gb.error) return 0;
    const hh = pairGaps(H, H);
    if (!hh.length) return 0;
    const target = hh.reduce((s, v) => s + v, 0) / hh.length, T = target * (opt.soft === undefined ? 0.35 : +opt.soft);
    const ab = pairGaps(ga, gb), aH = pairGaps(ga, H), Hb = pairGaps(H, gb);
    if (!ab.length || !aH.length || !Hb.length) return 0;
    const want = openness(aH, T) + openness(Hb, T) - openness(hh, T);
    const strength = opt.strength === undefined ? 1 : +opt.strength;
    let k = (want - openness(ab, T)) * strength;
    // Never more than maxKern x the H-H gap, and the closest ink (also looking a little up and down) keeps minGap
    k = Math.max(k, -(opt.maxKern === undefined ? 1 : +opt.maxKern) * target);
    const minGap = (opt.minGap === undefined ? 0.3 : +opt.minGap) * target;
    k = Math.max(k, minGap - closest(ga, gb, Math.round(target * 0.3 / KSTEP)));
    if (opt.tightenOnly !== false) k = Math.min(0, k);
    return Math.round(k / 5) * 5;
  }

  const api = {
    CAP, YM, REF, GLOBAL_PARAMS, BAR_LEVELS, DEFS, ORDER, PLAIN_COUNTERS, NO_CHAMFER,
    makeCtx, defaultState, glyphParams, flagOf, buildGlyph, buildAll, glyphForChar, unicodesOf, labelOf,
    fromPythonParams, toRelative, MATCH_TOL, stencilBand, autoKern, KERN_PAIRS,
  };
  root.MECH = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
