/* MECHMODEL Editor UI */
(function () {
  "use strict";
  const M = window.MECH, F = window.MECHSFNT;
  const $ = (s) => document.querySelector(s);
  const el = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const k in attrs) {
      if (k === "class") e.className = attrs[k];
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== undefined && attrs[k] !== null) e.setAttribute(k, attrs[k]);
    }
    for (const c of kids) if (c !== null && c !== undefined) e.append(c);
    return e;
  };
  const SVGNS = "http://www.w3.org/2000/svg";
  const sv = (tag, attrs = {}) => {
    const e = document.createElementNS(SVGNS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  };
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const r1 = (v) => Math.round(v * 10) / 10;

  // ---- State, persistence, undo ----
  const KEY = "mechmodel-editor-state-v1";
  let state = M.defaultState();
  try {
    const saved = localStorage.getItem(KEY);
    if (saved) state = normalize(JSON.parse(saved));
  } catch (e) { /* storage unavailable: start from the defaults */ }
  let selected = "A";
  let editMode = "corner";        // "corner": click corners to set chamfers / "vertex": edit points
  let vsel = null;                // selected point: {ci, i} (rule outline) or {ci, si, k} (fixed outline)
  let vmulti = [];                // all selected points in the order they were picked (vsel is the last)
  let drag = null;
  let built = {};
  let snapshot = JSON.stringify(state);
  const undoStack = [], redoStack = [];

  function normalize(s) {
    if (!s || s.format !== "mechmodel-editor") return M.fromPythonParams(s || {});
    const d = M.defaultState();
    const st = {
      format: d.format, version: d.version,
      font: Object.assign(d.font, s.font || {}),
      global: Object.assign(d.global, s.global || {}),
      spacing: Object.assign(d.spacing, s.spacing || {}),
      glyphs: s.glyphs || {},
      kerning: Array.isArray(s.kerning) ? s.kerning : [],
      kernDefaults: 1,
      rev: d.rev,
    };
    // rev 2: & became one built-in shape. Its old style choice, vertex edits and corner settings were
    // made for the old shapes, so they are dropped (spacing and position are kept)
    if (!(s.rev >= 2) && st.glyphs.ampersand) {
      const a = st.glyphs.ampersand;
      for (const k of ["params", "edits", "corners", "fixed"]) delete a[k];
      if (!Object.keys(a).length) delete st.glyphs.ampersand;
    }
    // rev 3: glyph settings became relative to the default adjustments
    if (!(s.rev >= 3)) M.toRelative(st);
    // Saves from before the default pairs existed get the missing common pairs once
    if (!s.kernDefaults) {
      const have = new Set(st.kerning.map((k) => (k.l + k.r).toUpperCase()));
      for (const p of M.KERN_PAIRS) if (!have.has(p)) st.kerning.push({ l: p[0], r: p[1], v: 0, auto: true });
    }
    return st;
  }

  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
  }

  // Called while a control moves: rebuild only
  function changed() { persist(); scheduleRebuild(); }
  // Called when a change is finished: one undo step
  function commit() {
    const now = JSON.stringify(state);
    if (now === snapshot) return;
    undoStack.push(snapshot);
    if (undoStack.length > 300) undoStack.shift();
    redoStack.length = 0;
    snapshot = now;
    persist();
    updateUndoButtons();
    scheduleRebuild();
  }
  function restore(json) {
    state = normalize(JSON.parse(json));
    snapshot = json;
    persist();
    renderAllPanels();
    rebuild();
    updateUndoButtons();
    if (vsel && !pointOf(vsel)) { setSel(null); renderCanvas(); renderVtxBar(); }
  }
  function flushPending() {
    // A change still in progress (e.g. a typed number not yet confirmed) becomes its own undo step first
    if (JSON.stringify(state) !== snapshot) commit();
  }
  function undo() { flushPending(); if (undoStack.length) { redoStack.push(snapshot); restore(undoStack.pop()); } }
  function redo() { if (JSON.stringify(state) !== snapshot) return; if (redoStack.length) { undoStack.push(snapshot); restore(redoStack.pop()); } }
  function updateUndoButtons() {
    $("#undo").disabled = !undoStack.length;
    $("#redo").disabled = !redoStack.length;
  }

  const gs = (name) => (state.glyphs[name] = state.glyphs[name] || {});
  function tidyGlyph(name) {
    const g = state.glyphs[name];
    if (!g) return;
    if (g.params && !Object.keys(g.params).length) delete g.params;
    if (g.corners && !g.corners.length) delete g.corners;
    if (g.edits && !g.edits.length) delete g.edits;
    if (g.bars && !g.bars.length) delete g.bars;
    if (g.stencils && !g.stencils.length) delete g.stencils;
    for (const k of ["width", "lsb", "rsb", "offX", "offY"]) if (!g[k]) delete g[k];
    if (g.scale === undefined || +g.scale === 100 || !+g.scale) delete g.scale;
    for (const k of ["noChamfer", "plainCounters", "stencilAuto"]) if (g[k] === null || g[k] === undefined) delete g[k];
    if (!Object.keys(g).length) delete state.glyphs[name];
  }

  // ---- Building ----
  let rebuildTimer = 0, fontTimer = 0;
  function scheduleRebuild() {
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(rebuild, 16);
  }
  function rebuild() {
    const t0 = performance.now();
    built = M.buildAll(state);
    renderGrid();
    renderCanvas();
    renderGlyphMeta();
    refreshKernWarnings();
    renderOverrideList();
    renderVtxBar();
    renderEditInfo();
    refreshStencilInfo();
    const errs = M.ORDER.filter((n) => built[n].error);
    $("#status").textContent = errs.length ? `形を作れない文字: ${errs.map(M.labelOf).join(" ")}` : `${Math.round(performance.now() - t0)} ms`;
    $("#status").style.color = errs.length ? "var(--warn)" : "";
    clearTimeout(fontTimer);
    fontTimer = setTimeout(updatePreviewFont, 120);
  }

  function fontSpec() {
    const sq = (pts) => pts.map((p) => ["L", p]);
    const glyphs = [{ name: ".notdef", unicodes: [], adv: 500,
      contours: [sq([[50, 0], [450, 0], [450, 700], [50, 700]]), sq([[110, 60], [110, 640], [390, 640], [390, 60]])] }];
    for (const n of M.ORDER) {
      const g = built[n];
      glyphs.push({ name: n, unicodes: M.unicodesOf(n), adv: g.adv,
        contours: g.error ? [] : g.contours.map((segs) => segs.map((s) => [s[0], ...s.slice(1).map((p) => place(g, p))])) });
    }
    const idx = Object.fromEntries(glyphs.map((g, i) => [g.name, i]));
    const kern = [];
    const seen = new Set();
    // In monospace mode the kerning stays out of the font unless asked for (it would break the fixed width)
    const useKern = state.spacing.mode !== "mono" || !!+state.spacing.kern_in_mono;
    for (const k of useKern ? state.kerning : []) {
      const a = M.glyphForChar(k.l || ""), b = M.glyphForChar(k.r || ""), v = kernValue(k);
      if (!a || !b || !v) continue;
      const key = a + "|" + b;
      if (seen.has(key)) continue;       // the first row of a pair wins
      seen.add(key);
      kern.push([idx[a], idx[b], v]);
    }
    return { family: state.font.family || "MECHMODEL", style: state.font.style || "Regular",
      version: state.font.version || "1.000", mono: state.spacing.mode === "mono", glyphs, kern };
  }

  // ---- Preview font ----
  let fontSerial = 0, currentFace = null;
  async function updatePreviewFont() {
    try {
      const bytes = F.makeOTF(fontSpec());
      const fam = "MechPreview" + (++fontSerial);
      const face = new FontFace(fam, bytes.buffer);
      await face.load();
      document.fonts.add(face);
      if (currentFace) document.fonts.delete(currentFace);
      currentFace = face;
      document.documentElement.style.setProperty("--pv-font", `"${fam}"`);
      for (const e of document.querySelectorAll(".pv")) e.style.fontFamily = `"${fam}", monospace`;
      // Widths changed: move the kerning caret to the new place
      requestAnimationFrame(placeKernCaret);
      $("#fontNote").textContent = "";
    } catch (e) {
      $("#fontNote").textContent = "プレビュー用フォントを作れませんでした: " + (e.message || e);
    }
  }

  const typing0 = (t) => t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA";
  function renderPreview() {
    closeKernPop();
    const t = $("#previewText").value;
    $("#pvBig").textContent = t;
    $("#pvSmall").textContent = "THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG\n0123456789 R&D 50% $801 #7 (A) [B] <C> \"D\" 'E' F! G? H: I; J/K\\L+M=N*O-P_Q, R.";
    const k = $("#kernOn").checked ? "normal" : "none";
    for (const e of document.querySelectorAll(".pv")) e.style.fontKerning = k;
  }

  // ---- Drawing ----
  // Shape coordinates -> drawing/font coordinates (whole-glyph scale, then shift)
  const place = (g, p) => [p[0] * (g.sc || 1) + g.dx, p[1] * (g.sc || 1) + (g.dy || 0)];
  function pathD(g) {
    let d = "";
    const P = (p) => { const q = place(g, p); return `${r1(q[0])} ${r1(q[1])}`; };
    for (const segs of g.contours) {
      const st = segs[segs.length - 1], s0 = st[st.length - 1];
      d += `M${P(s0)}`;
      for (const s of segs) {
        if (s[0] === "L") d += `L${P(s[1])}`;
        else d += `C${P(s[1])} ${P(s[2])} ${P(s[3])}`;
      }
      d += "Z";
    }
    return d;
  }

  const glyphModified = (n) => !!state.glyphs[n];

  function renderGrid() {
    const grid = $("#grid");
    if (!grid.children.length) {
      for (const n of M.ORDER) {
        const card = el("div", { class: "gc", "data-n": n, title: n, onclick: () => select(n) });
        card.append(sv("svg", { preserveAspectRatio: "xMidYMid meet" }), el("div", { class: "lb" }, M.labelOf(n)));
        grid.append(card);
      }
    }
    for (const card of grid.children) {
      const n = card.dataset.n, g = built[n];
      card.classList.toggle("sel", n === selected);
      card.classList.toggle("err", !!g.error);
      card.classList.toggle("mod", glyphModified(n));
      const svg = card.querySelector("svg");
      const w = Math.max(g.adv, 200);
      svg.setAttribute("viewBox", `${-(w - g.adv) / 2 - 20} -880 ${w + 40} 1160`);
      svg.innerHTML = "";
      const gg = sv("g", { transform: "scale(1,-1)" });
      gg.append(sv("rect", { x: 0, y: -240, width: g.adv, height: 1100, fill: "#f6f6f3" }));
      gg.append(sv("path", { d: pathD(g), fill: "var(--ink)", "fill-rule": "nonzero" }));
      svg.append(gg);
    }
  }

  function select(n) {
    selected = n;
    setSel(null);
    hidePop();
    renderGlyphPanel();
    renderGrid();
    renderCanvas();
    renderGlyphMeta();
  }

  function renderGlyphMeta() {
    const g = built[selected];
    $("#selLabel").textContent = M.labelOf(selected);
    const bits = [`${selected}`, `形の幅 ${r1(g.w)}`];
    if (g.ix0 !== undefined && (Math.abs(g.ix0) > 0.05 || Math.abs(g.ix1 - g.w) > 0.05)) bits.push(`アウトラインの幅 ${r1(g.ix1 - g.ix0)}`);
    bits.push(`送り幅 ${g.adv}`);
    if (g.lsb !== undefined) bits.push(`左余白 ${r1(g.lsb)}`, `右余白 ${r1(g.rsb)}`);
    if (g.error) bits.push("⚠ " + g.error);
    $("#selMeta").textContent = bits.join(" · ");
  }

  // Corner states
  function cornerState(k) {
    if (k.override !== null) return "ovr";
    return k.size > 0.5 ? "cut" : "none";
  }

  function renderCanvas() {
    const svg = $("#canvas"), g = built[selected];
    svg.innerHTML = "";
    const padX = 120;
    svg.setAttribute("viewBox", `${-padX} -900 ${g.adv + 2 * padX} 1200`);
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    const root = sv("g", { transform: "scale(1,-1)" });
    const line = (x1, y1, x2, y2, c, dash) => root.append(sv("line", { x1, y1, x2, y2, stroke: c, "stroke-width": 2, "stroke-dasharray": dash || "", "vector-effect": "non-scaling-stroke" }));
    root.append(sv("rect", { x: 0, y: -240, width: g.adv, height: 1100, fill: "#fafaf8", stroke: "#d5d5d0", "vector-effect": "non-scaling-stroke" }));
    for (const y of [0, 700]) line(-padX, y, g.adv + padX, y, "#c9c9c3");
    line(-padX, 350, g.adv + padX, 350, "#e2e2dd", "6 6");
    if (selected !== "space") {
      // Where the side bearings end: the outline's left/right ends (or the shape box); they stay put when
      // the whole glyph is shifted
      const x0 = (g.dx0 === undefined ? g.dx : g.dx0) + (g.ix0 || 0) * g.sc;
      const x1 = x0 + ((g.ix1 === undefined ? g.w : g.ix1) - (g.ix0 || 0)) * g.sc;
      line(x0, -240, x0, 860, "#cfd9ec", "6 6");
      line(x1, -240, x1, 860, "#cfd9ec", "6 6");
    }
    root.append(sv("path", { d: pathD(g), fill: "var(--ink)", "fill-opacity": editMode === "vertex" ? .22 : .88 }));
    if (!g.fixed) {
      const C = M.makeCtx(state.global);
      for (const st of g.stencilLines || []) {
        // Centre line of the cut, limited to the drawing area
        const b = M.stencilBand(Object.assign({}, st, { gap: 0, len: st.len === null || st.len === undefined || st.len === "" ? 1400 : st.len }), C);
        const p0 = place(g, b[0]), p2 = place(g, b[2]);
        root.append(sv("line", { x1: p0[0], y1: p0[1], x2: p2[0], y2: p2[1], stroke: "var(--warn)", "stroke-width": 1.5, "stroke-dasharray": "8 6", "vector-effect": "non-scaling-stroke" }));
      }
    }
    svg.append(root);
    if (editMode === "vertex") { drawVertices(svg, g); return; }
    // Corner markers (drawn unflipped so the hit areas stay round)
    const mk = sv("g");
    const ovs = (state.glyphs[selected] || {}).corners || [];
    for (const k of g.corners) {
      const st = cornerState(k);
      const fill = st === "ovr" ? "var(--warn)" : st === "cut" ? "var(--accent)" : "#fff";
      const stroke = st === "none" ? "#9a9a94" : "#fff";
      const c = sv("circle", { cx: place(g, [k.x, k.y])[0], cy: -place(g, [k.x, k.y])[1], r: 15, fill, stroke, "stroke-width": 3, class: "mk", "vector-effect": "non-scaling-stroke" });
      const t = sv("title");
      const kind = k.hole ? "穴の角" : "外側の角";
      t.textContent = `${kind} (${r1(k.x)}, ${r1(k.y)}) 面取り ${r1(k.applied || 0)}` + (k.override !== null ? "（個別）" : "（ルール）");
      c.append(t);
      c.addEventListener("click", (ev) => { ev.stopPropagation(); showPop(k, ev); });
      mk.append(c);
    }
    svg.append(mk);
    if (g.unmatched.length && ovs.length) {
      // nothing drawn: listed in the panel
    }
  }

  // ---- Vertex editing ----
  // Points of the outline being edited: the rule outline before chamfering, or the fixed outline
  function editPoints(g) {
    const out = [];
    if (g.fixed) {
      const fx = state.glyphs[selected].fixed;
      fx.contours.forEach((segs, ci) => segs.forEach((s, si) => {
        if (s[0] === "C") { out.push({ ci, si, k: "c1", p: s[1], on: false }); out.push({ ci, si, k: "c2", p: s[2], on: false }); }
        out.push({ ci, si, k: "p", p: s[s.length - 1], on: true });
      }));
    } else {
      g.raw.forEach((c, ci) => c.pts.forEach((p, i) => out.push({ ci, i, p, on: true, hole: c.hole })));
    }
    return out;
  }
  const sameSel = (a, b) => a && b && a.ci === b.ci && a.i === b.i && a.si === b.si && a.k === b.k;
  const segStart = (segs, si) => { const q = segs[(si - 1 + segs.length) % segs.length]; return q[q.length - 1]; };

  function pointOf(sel) {
    const g = built[selected];
    if (!sel) return null;
    if (g.fixed) {
      const segs = state.glyphs[selected].fixed.contours[sel.ci], s = segs && segs[sel.si];
      if (!s) return null;
      return sel.k === "c1" ? s[1] : sel.k === "c2" ? s[2] : s[s.length - 1];
    }
    const c = g.raw[sel.ci];
    return c && c.pts[sel.i];
  }

  // The points before and after the selection (for aligning)
  function neighbours(sel) {
    const g = built[selected];
    if (g.fixed) {
      const segs = state.glyphs[selected].fixed.contours[sel.ci], s = segs[sel.si];
      if (sel.k !== "p") return [segStart(segs, sel.si), s[s.length - 1]];
      const nx = segs[(sel.si + 1) % segs.length];
      return [segStart(segs, sel.si), nx[nx.length - 1]];
    }
    const pts = g.raw[sel.ci].pts, n = pts.length;
    return [pts[(sel.i - 1 + n) % n], pts[(sel.i + 1) % n]];
  }

  function drawVertices(svg, g) {
    const X = (p) => r1(place(g, p)[0]), Y = (p) => r1(-place(g, p)[1]);
    const layer = sv("g");
    const ns = { "vector-effect": "non-scaling-stroke" };
    if (g.fixed) {
      state.glyphs[selected].fixed.contours.forEach((segs, ci) => segs.forEach((s, si) => {
        const a = segStart(segs, si), e = s[s.length - 1];
        const d = `M${X(a)} ${Y(a)}` + (s[0] === "L" ? `L${X(e)} ${Y(e)}` : `C${X(s[1])} ${Y(s[1])} ${X(s[2])} ${Y(s[2])} ${X(e)} ${Y(e)}`);
        layer.append(sv("path", Object.assign({ d, fill: "none", stroke: "var(--accent)", "stroke-width": 1.5 }, ns)));
        const hit = sv("path", Object.assign({ d, fill: "none", stroke: "transparent", "stroke-width": 12, class: "edge" }, ns));
        hit.addEventListener("dblclick", (ev) => { ev.stopPropagation(); addOnEdge({ ci, si }, toFont(ev)); });
        layer.append(hit);
        if (s[0] === "C") {
          layer.append(sv("line", Object.assign({ x1: X(a), y1: Y(a), x2: X(s[1]), y2: Y(s[1]), stroke: "#9db8e8" }, ns)));
          layer.append(sv("line", Object.assign({ x1: X(e), y1: Y(e), x2: X(s[2]), y2: Y(s[2]), stroke: "#9db8e8" }, ns)));
        }
      }));
    } else {
      g.raw.forEach((c, ci) => {
        const n = c.pts.length;
        layer.append(sv("path", Object.assign({ d: "M" + c.pts.map((p) => `${X(p)} ${Y(p)}`).join("L") + "Z", fill: "none", stroke: "var(--accent)", "stroke-width": 1.5 }, ns)));
        c.pts.forEach((p, i) => {
          const q = c.pts[(i + 1) % n];
          const hit = sv("line", Object.assign({ x1: X(p), y1: Y(p), x2: X(q), y2: Y(q), stroke: "transparent", "stroke-width": 12, class: "edge" }, ns));
          hit.addEventListener("dblclick", (ev) => { ev.stopPropagation(); addOnEdge({ ci, i }, toFont(ev)); });
          layer.append(hit);
        });
      });
    }
    for (const v of editPoints(g)) {
      const order = vmulti.findIndex((m) => sameSel(m, v));
      const sel = order >= 0, cx = X(v.p), cy = Y(v.p);
      const fill = sel ? "var(--warn)" : v.on ? "#fff" : "#dbe8fd";
      const m = v.on ? sv("rect", { x: cx - 11, y: cy - 11, width: 22, height: 22, fill, stroke: sel ? "var(--warn)" : "var(--accent)", "stroke-width": 2.5, class: "vx", ...ns })
        : sv("circle", { cx, cy, r: 10, fill, stroke: "var(--accent)", "stroke-width": 2, class: "vx", ...ns });
      const t = sv("title");
      t.textContent = `(${r1(v.p[0])}, ${r1(v.p[1])})` + (v.on ? "" : " 曲線の制御点");
      m.append(t);
      m.addEventListener("pointerdown", (ev) => startDrag(v, ev));
      layer.append(m);
      if (order >= 0 && vmulti.length > 1) {
        const tx = sv("text", { x: cx + 16, y: cy - 14, "font-size": 34, "font-weight": 700, fill: "var(--warn)", "pointer-events": "none" });
        tx.textContent = String(order + 1);
        layer.append(tx);
      }
    }
    svg.append(layer);
  }

  function toFont(ev) {
    const svg = $("#canvas"), pt = svg.createSVGPoint();
    pt.x = ev.clientX; pt.y = ev.clientY;
    const p = pt.matrixTransform(svg.getScreenCTM().inverse());
    const g = built[selected], s = g.sc || 1;
    return [(p.x - g.dx) / s, (-p.y - g.dy) / s];
  }
  // Shape units per screen pixel (includes the whole-glyph scale)
  const unitsPerPx = () => { const svg = $("#canvas"); return 1 / svg.getScreenCTM().a / ((built[selected] && built[selected].sc) || 1); };

  function setSel(s) { vsel = s; vmulti = s ? [s] : []; }

  function startDrag(v, ev) {
    ev.preventDefault();
    ev.stopPropagation();
    const s0 = { ci: v.ci, i: v.i, si: v.si, k: v.k };
    if (ev.shiftKey) {                       // Shift+click: add to / remove from the selection, no drag
      const at = vmulti.findIndex((m) => sameSel(m, s0));
      if (at >= 0) vmulti.splice(at, 1); else vmulti.push(s0);
      vsel = vmulti[vmulti.length - 1] || null;
      renderCanvas();
      renderVtxBar();
      return;
    }
    if (!vmulti.some((m) => sameSel(m, s0))) vmulti = [s0];
    vsel = s0;
    const orig = pointOf(vsel).slice();
    // Dragging one point of a multi-selection moves them all
    drag = { start: toFont(ev), orig, moved: false, others: vmulti.filter((m) => !sameSel(m, vsel)).map((m) => ({ s: m, o: pointOf(m).slice() })) };
    renderCanvas();
    renderVtxBar();
    window.addEventListener("pointermove", onDrag);
    window.addEventListener("pointerup", endDrag, { once: true });
  }
  function onDrag(ev) {
    if (!drag) return;
    const [mx, my] = toFont(ev);
    let x = drag.orig[0] + mx - drag.start[0], y = drag.orig[1] + my - drag.start[1];
    if (ev.shiftKey) {                       // keep horizontal or vertical
      if (Math.abs(x - drag.orig[0]) > Math.abs(y - drag.orig[1])) y = drag.orig[1]; else x = drag.orig[0];
    }
    if (!ev.altKey) {                        // snap to the neighbours' x / y (hold option to turn off)
      const tol = 8 * unitsPerPx();
      for (const q of neighbours(vsel)) {
        if (Math.abs(x - q[0]) < tol) x = q[0];
        if (Math.abs(y - q[1]) < tol) y = q[1];
      }
    }
    x = Math.round(x); y = Math.round(y);
    drag.moved = true;
    const ddx = x - drag.orig[0], ddy = y - drag.orig[1];
    const moves = [[vsel, [x, y]]].concat(drag.others.map((m) => [m.s, [m.o[0] + ddx, m.o[1] + ddy]]));
    for (const [sl, p] of moves) movePoint(sl, p);
    livePreview();
  }
  function endDrag() {
    window.removeEventListener("pointermove", onDrag);
    const moved = drag && drag.moved;
    drag = null;
    for (const e of (state.glyphs[selected] || {}).edits || []) delete e._live;
    if (moved) { commit(); rebuild(); }
  }

  // Move the selected point to p. live: during a drag (rebuild this glyph only, no undo step)
  function setPoint(p, live) {
    if (!pointOf(vsel)) return;
    movePoint(vsel, p);
    if (live) livePreview(); else { commit(); rebuild(); }
  }
  function livePreview() {
    persist();
    built[selected] = M.buildGlyph(state, selected);
    renderCanvas();
    renderVtxBar();
  }
  // Move one point (state only). On the rule outline the point is found by where it is now.
  function movePoint(sel, p) {
    const g = built[selected], cur = pointOf(sel);
    if (!cur) return;
    if (g.fixed) {
      const segs = state.glyphs[selected].fixed.contours[sel.ci], s = segs[sel.si];
      const ddx = p[0] - cur[0], ddy = p[1] - cur[1];
      const shift = (q) => { q[0] += ddx; q[1] += ddy; };
      if (sel.k === "p") {                    // an on-curve point carries its handles along
        if (s[0] === "C") shift(s[2]);
        const nx = segs[(sel.si + 1) % segs.length];
        if (nx[0] === "C") shift(nx[1]);
      }
      cur[0] = p[0]; cur[1] = p[1];
    } else {
      const edits = gs(selected).edits = gs(selected).edits || [];
      // While dragging, the same point updates its own move instead of adding one per mouse move
      const prev = drag && edits.find((e) => e.t === "move" && e._live && sameSel(e._live, sel));
      if (prev) prev.to = [p[0], p[1]];
      else {
        const e = { t: "move", c: locator(cur, g, sel), to: [p[0], p[1]] };
        if (drag) Object.defineProperty(e, "_live", { value: sel, enumerable: false, configurable: true });
        edits.push(e);
      }
    }
  }
  const locator = (p, g, sel = vsel) => ({ x: Math.round(p[0] / (g.w || 1) * 100000) / 100000, y: Math.round(p[1] * 1000) / 1000, hole: !!g.raw[sel.ci].hole });

  // ---- Operations on several points ----
  const rnd1 = (v) => Math.round(v * 10) / 10;
  function makeParallel() {
    // 1-2 becomes parallel to 3-4: point 1 stays, point 2 turns around it (same length, same side)
    if (vmulti.length !== 4) return;
    const [a, b, c, d] = vmulti.map((m) => pointOf(m).slice());
    let ux = d[0] - c[0], uy = d[1] - c[1];
    const ul = Math.hypot(ux, uy), len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (ul < 1e-9 || len < 1e-9) { alert("同じ場所にある 2 点では向きが決まらないよ。"); return; }
    ux /= ul; uy /= ul;
    if ((b[0] - a[0]) * ux + (b[1] - a[1]) * uy < 0) { ux = -ux; uy = -uy; }
    movePoint(vmulti[1], [rnd1(a[0] + ux * len), rnd1(a[1] + uy * len)]);
    commit(); rebuild();
  }
  // Point 1 stays, point 2 slides along the 1-2 direction until 1-2 is len long
  function setLength12(len) {
    const [a, b] = vmulti.slice(0, 2).map((m) => pointOf(m).slice());
    const cur = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (cur < 1e-9) { alert("1 と 2 が同じ場所だと向きが決まらないよ。"); return; }
    const k = len / cur;
    movePoint(vmulti[1], [rnd1(a[0] + (b[0] - a[0]) * k), rnd1(a[1] + (b[1] - a[1]) * k)]);
    commit(); rebuild();
  }
  function matchLength() {
    // 1-2 gets the length of 3-4
    if (vmulti.length !== 4) return;
    const [, , c, d] = vmulti.map((m) => pointOf(m));
    setLength12(Math.hypot(d[0] - c[0], d[1] - c[1]));
  }
  // Copied length (kept across glyphs, not saved)
  let lenClip = null;
  function copyLength() {
    if (vmulti.length < 2) return;
    const [a, b] = vmulti.slice(0, 2).map((m) => pointOf(m));
    lenClip = rnd1(Math.hypot(b[0] - a[0], b[1] - a[1]));
    renderVtxBar();
  }
  function pasteLength() {
    if (vmulti.length < 2 || lenClip === null) return;
    setLength12(lenClip);
  }
  function alignOnLine() {
    // The points between the first and the last picked go to the nearest place on the line through them
    if (vmulti.length < 3) return;
    const pts = vmulti.map((m) => pointOf(m).slice()), a = pts[0], b = pts[pts.length - 1];
    const ex = b[0] - a[0], ey = b[1] - a[1], l2 = ex * ex + ey * ey;
    if (l2 < 1e-9) { alert("最初と最後の点が同じ場所だと線が決まらないよ。"); return; }
    vmulti.slice(1, -1).forEach((m, k) => {
      const p = pts[k + 1], t = ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / l2;
      movePoint(m, [rnd1(a[0] + ex * t), rnd1(a[1] + ey * t)]);
    });
    commit(); rebuild();
  }
  // Centre lines of the glyph: x = half the width, y = half the cap height
  function toCentre(axis) {
    // One point goes onto the centre line; several points move together so the middle of the group lands on it
    const g = built[selected], pts = vmulti.map((m) => pointOf(m).slice());
    if (!pts.length) return;
    const k = axis === "x" ? 0 : 1, c = axis === "x" ? g.w / 2 : M.CAP / 2;
    const vals = pts.map((p) => p[k]), mid = (Math.min(...vals) + Math.max(...vals)) / 2, d = c - mid;
    vmulti.forEach((m, i) => { const p = pts[i].slice(); p[k] = rnd1(p[k] + d); movePoint(m, p); });
    commit(); rebuild();
  }
  function mirrorPairs(axis) {
    // Picked in pairs (1-2, 3-4, ...): the first of each pair goes to the mirror image of the second
    if (vmulti.length < 2 || vmulti.length % 2) return;
    const g = built[selected], pts = vmulti.map((m) => pointOf(m).slice());
    for (let i = 0; i < vmulti.length; i += 2) {
      const q = pts[i + 1];
      movePoint(vmulti[i], axis === "x" ? [rnd1(g.w - q[0]), q[1]] : [q[0], rnd1(M.CAP - q[1])]);
    }
    commit(); rebuild();
  }
  function nudgeSelection(dx, dy) {
    const moves = vmulti.map((m) => [m, pointOf(m).slice()]);
    for (const [m, p] of moves) movePoint(m, [p[0] + dx, p[1] + dy]);
    commit(); rebuild();
  }

  function deletePoint() {
    const g = built[selected];
    if (!vsel) return;
    if (g.fixed) {
      const segs = state.glyphs[selected].fixed.contours[vsel.ci];
      if (vsel.k !== "p") { alert("消せるのは角の点（四角）だけだよ。制御点は辺を直線にすると消える。"); return; }
      if (segs.length <= 3) { alert("点が 3 つより少なくなるので消せないよ。"); return; }
      segs.splice(vsel.si, 1);
    } else {
      if (g.raw[vsel.ci].pts.length <= 3) { alert("点が 3 つより少なくなるので消せないよ。"); return; }
      gs(selected).edits = (gs(selected).edits || []).concat([{ t: "del", c: locator(pointOf(vsel), g) }]);
    }
    setSel(null);
    commit(); rebuild();
  }

  function splitCubic(a, s, t) {
    const L = (p, q) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    const ab = L(a, s[1]), bc = L(s[1], s[2]), cd = L(s[2], s[3]), abc = L(ab, bc), bcd = L(bc, cd), m = L(abc, bcd);
    return [["C", ab, abc, m], ["C", bcd, cd, s[3].slice()]];
  }

  // Add a point on an edge: ref is the edge's first point ({ci, i}) or the segment ({ci, si}); at = where
  function addOnEdge(ref, at) {
    const g = built[selected];
    if (g.fixed) {
      const segs = state.glyphs[selected].fixed.contours[ref.ci], s = segs[ref.si], a = segStart(segs, ref.si);
      let parts;
      if (s[0] === "L") parts = [["L", [Math.round(at[0]), Math.round(at[1])]], ["L", s[1].slice()]];
      else {
        let bt = 0.5, bd = Infinity;            // the nearest place on the curve
        for (let i = 1; i < 100; i++) {
          const t = i / 100, q = splitCubic(a, s, t)[0][3], d = Math.hypot(q[0] - at[0], q[1] - at[1]);
          if (d < bd) { bd = d; bt = t; }
        }
        parts = splitCubic(a, s, bt);
      }
      segs.splice(ref.si, 1, ...parts);
      setSel({ ci: ref.ci, si: ref.si, k: "p" });
    } else {
      const pts = g.raw[ref.ci].pts, p = pts[ref.i], q = pts[(ref.i + 1) % pts.length];
      // Put it exactly on the edge (closest point), rounded
      const ex = q[0] - p[0], ey = q[1] - p[1], l2 = ex * ex + ey * ey || 1;
      const t = Math.max(0.02, Math.min(0.98, ((at[0] - p[0]) * ex + (at[1] - p[1]) * ey) / l2));
      const np = [Math.round((p[0] + ex * t) * 10) / 10, Math.round((p[1] + ey * t) * 10) / 10];
      gs(selected).edits = (gs(selected).edits || []).concat([{ t: "add", c: locator(p, g, { ci: ref.ci }), to: np }]);
      setSel({ ci: ref.ci, i: ref.i + 1 });
    }
    commit(); rebuild();
  }

  function addAfterSelected() {
    const g = built[selected];
    if (!vsel) return;
    if (g.fixed) {
      const segs = state.glyphs[selected].fixed.contours[vsel.ci];
      const si = (vsel.si + (vsel.k === "p" ? 1 : 0)) % segs.length, s = segs[si], a = segStart(segs, si), e = s[s.length - 1];
      addOnEdge({ ci: vsel.ci, si }, s[0] === "C" ? splitCubic(a, s, 0.5)[0][3] : [(a[0] + e[0]) / 2, (a[1] + e[1]) / 2]);
    } else {
      const pts = g.raw[vsel.ci].pts, p = pts[vsel.i], q = pts[(vsel.i + 1) % pts.length];
      addOnEdge({ ci: vsel.ci, i: vsel.i }, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]);
    }
  }

  // A new vertex where line 1-2 meets line 3-4 (both taken as endless lines)
  function addIntersection() {
    if (vmulti.length !== 4) return;
    const g = built[selected], [p1, p2, p3, p4] = vmulti.map((m) => pointOf(m).slice());
    const dx1 = p2[0] - p1[0], dy1 = p2[1] - p1[1], dx2 = p4[0] - p3[0], dy2 = p4[1] - p3[1];
    const den = dx1 * dy2 - dy1 * dx2;
    if (Math.abs(den) < 1e-9 * (Math.hypot(dx1, dy1) * Math.hypot(dx2, dy2) || 1)) { alert("1→2 と 3→4 が平行だから、交わらないよ。"); return; }
    const t = ((p3[0] - p1[0]) * dy2 - (p3[1] - p1[1]) * dx2) / den;
    const X = [rnd1(p1[0] + dx1 * t), rnd1(p1[1] + dy1 * t)];
    // Where to put it in the outline:
    //  1. 2 and 3 (or 4 and 1) are neighbours: the two edges meet there, so the crossing goes between them
    //  2. otherwise on whichever picked edge (1-2 or 3-4, when they are real edges) is nearer to the crossing
    //  3. otherwise on the edge of the outline nearest to the crossing
    const vtx = (m) => (g.fixed ? m.k === "p" : true);
    const count = (ci) => (g.fixed ? state.glyphs[selected].fixed.contours[ci].length : g.raw[ci].pts.length);
    const idx = (m) => (g.fixed ? m.si : m.i);
    const edgeOf = (a, b) => {           // {ci, i} of the edge between picked points a and b, or null
      const ma = vmulti[a], mb = vmulti[b];
      if (!vtx(ma) || !vtx(mb) || ma.ci !== mb.ci) return null;
      const n = count(ma.ci);
      if ((idx(ma) + 1) % n === idx(mb)) return { ci: ma.ci, i: idx(ma) };
      if ((idx(mb) + 1) % n === idx(ma)) return { ci: ma.ci, i: idx(mb) };
      return null;
    };
    const ends = (ci, i) => {
      if (!g.fixed) { const pts = g.raw[ci].pts; return [pts[i], pts[(i + 1) % pts.length]]; }
      const segs = state.glyphs[selected].fixed.contours[ci], s = segs[i], e = segs[(i + 1) % segs.length];
      return [s[s.length - 1], e[e.length - 1]];
    };
    const dist = (e) => {
      const [p, q] = ends(e.ci, e.i), ex = q[0] - p[0], ey = q[1] - p[1], l2 = ex * ex + ey * ey || 1;
      const u = Math.max(0, Math.min(1, ((X[0] - p[0]) * ex + (X[1] - p[1]) * ey) / l2));
      return Math.hypot(p[0] + ex * u - X[0], p[1] + ey * u - X[1]);
    };
    let after = edgeOf(1, 2) || edgeOf(3, 0);
    if (!after) {
      const cand = [edgeOf(0, 1), edgeOf(2, 3)].filter(Boolean);
      if (cand.length) after = cand.reduce((b, e) => (dist(e) < dist(b) ? e : b));
    }
    if (!after) {
      let bd = Infinity;
      const nc = g.fixed ? state.glyphs[selected].fixed.contours.length : g.raw.length;
      for (let ci = 0; ci < nc; ci++) for (let i = 0; i < count(ci); i++) {
        const d = dist({ ci, i });
        if (d < bd) { bd = d; after = { ci, i }; }
      }
    }
    if (g.fixed) {
      const segs = state.glyphs[selected].fixed.contours[after.ci];
      segs.splice(after.i + 1, 0, ["L", X]);
      setSel({ ci: after.ci, si: after.i + 1, k: "p" });
    } else {
      const p = g.raw[after.ci].pts[after.i];
      gs(selected).edits = (gs(selected).edits || []).concat([{ t: "add", c: locator(p, g, { ci: after.ci }), to: X }]);
      setSel({ ci: after.ci, i: after.i + 1 });
    }
    commit(); rebuild();
  }

  function toggleCurve() {
    // The edge that ends at the selected point: straight <-> curve
    const segs = state.glyphs[selected].fixed.contours[vsel.ci], s = segs[vsel.si], a = segStart(segs, vsel.si), e = s[s.length - 1];
    if (s[0] === "L") segs[vsel.si] = ["C", [a[0] + (e[0] - a[0]) / 3, a[1] + (e[1] - a[1]) / 3], [a[0] + 2 * (e[0] - a[0]) / 3, a[1] + 2 * (e[1] - a[1]) / 3], e];
    else segs[vsel.si] = ["L", e];
    setSel({ ci: vsel.ci, si: vsel.si, k: "p" });
    commit(); rebuild();
  }

  function renderVtxBar() {
    const bar = $("#vtxBar"), g = built[selected];
    bar.innerHTML = "";
    if (!g) return;
    if (editMode === "corner") {
      bar.append(el("span", { class: "note" }, g.fixed
        ? "この文字は固定中だから、角の面取りはないよ。「頂点を編集」で形を直接直してね。"
        : "角の点をクリックすると、その角だけ面取りを変えられるよ。"));
      return;
    }
    vmulti = vmulti.filter((m) => pointOf(m));
    if (vmulti.length > 1) {
      const n = vmulti.length;
      bar.append(
        el("span", { class: "grp" }, el("b", {}, `${n} 点を選択中`), el("span", { class: "note" }, "（Shift＋クリックで追加・外す）")),
        el("span", { class: "grp" },
          el("button", { onclick: makeParallel, disabled: n === 4 ? null : "", title: "点 1 は動かさず、点 2 を回して 1→2 を 3→4 と平行にする（長さはそのまま）" }, "1→2 を 3→4 と平行に"),
          el("button", { onclick: matchLength, disabled: n === 4 ? null : "", title: "点 1 は動かさず、点 2 を 1→2 の向きのまま動かして、長さを 3→4 と同じにする" }, "1→2 の長さを 3→4 に合わせる"),
          el("button", { onclick: addIntersection, disabled: n === 4 ? null : "", title: "1→2 の線と 3→4 の線（どちらも先までのばした線）が交わる所に、新しい点を打つ" }, "1→2 と 3→4 の交点に点を打つ"),
          el("button", { onclick: alignOnLine, disabled: n >= 3 ? null : "", title: "間の点を、いちばん近い線上の位置へ動かす" }, `1 と ${n} を結ぶ線の上に並べる`)),
        el("span", { class: "grp" },
          el("button", { onclick: copyLength, title: "点 1 と点 2 の間の長さを覚える（ほかの文字でも使える）" }, "1→2 の長さをコピー"),
          el("button", { onclick: pasteLength, disabled: lenClip === null ? "" : null, title: "点 1 は動かさず、点 2 を 1→2 の向きのまま動かして、コピーした長さにする" },
            lenClip === null ? "1→2 に長さをペースト" : `1→2 に長さをペースト（${lenClip}）`)),
        el("span", { class: "grp" },
          el("button", { onclick: () => toCentre("x"), title: "まとまりの真ん中を、文字の幅の真ん中にそろえる（形はそのまま）" }, "X センターへ"),
          el("button", { onclick: () => toCentre("y"), title: "まとまりの真ん中を、高さ 350 にそろえる（形はそのまま）" }, "Y センターへ")),
        el("span", { class: "grp" },
          el("button", { onclick: () => mirrorPairs("x"), disabled: n % 2 ? "" : null, title: "左右の中心線で反転した位置" }, n === 2 ? "1 を 2 の左右ミラーへ" : "奇数番を次の番号の左右ミラーへ"),
          el("button", { onclick: () => mirrorPairs("y"), disabled: n % 2 ? "" : null, title: "高さ 350 の線で反転した位置" }, n === 2 ? "1 を 2 の上下ミラーへ" : "奇数番を次の番号の上下ミラーへ")),
        el("span", { class: "grp" }, el("button", { onclick: () => { setSel(null); renderCanvas(); renderVtxBar(); } }, "選択を解除")),
        el("span", { class: "note" }, (n === 4 ? "" : n < 3 ? "平行・長さは 4 点、一直線は 3 点以上。" : "平行・長さは 4 点ちょうどのとき。") + (n % 2 ? "ミラーは 2 点ずつ（偶数）選んだときに使えるよ。" : "")));
      return;
    }
    const p = pointOf(vsel);
    if (!p) {
      setSel(null);
      bar.append(el("span", { class: "note" }, (g.fixed ? "できあがりの形を編集中（固定）。" : "面取り前の形を編集中（面取りと丸みはあとから自動でかかる）。") +
        "点をクリックで選択、Shift＋クリックで複数選択。ドラッグで移動（ドラッグ中に Shift で水平・垂直だけ、option でスナップなし）。辺をダブルクリックで点を追加。矢印キーで 1 ずつ、Shift＋矢印で 10 ずつ動く。"));
      return;
    }
    const nx = el("input", { type: "number", step: 1, value: r1(p[0]) }), ny = el("input", { type: "number", step: 1, value: r1(p[1]) });
    const apply = () => setPoint([+nx.value, +ny.value], false);
    for (const i of [nx, ny]) i.addEventListener("change", apply);
    const [pv, nxp] = neighbours(vsel);
    const btn = (label, fn, title) => el("button", { onclick: fn, title: title || "" }, label);
    const kind = g.fixed && vsel.k !== "p" ? "制御点" : "点";
    bar.append(
      el("span", { class: "grp" }, el("b", {}, kind), " X", nx, " Y", ny),
      el("span", { class: "grp" },
        btn("前と水平", () => setPoint([p[0], pv[1]]), "前の点と同じ高さにする"),
        btn("前と垂直", () => setPoint([pv[0], p[1]]), "前の点と同じ横位置にする"),
        btn("次と水平", () => setPoint([p[0], nxp[1]]), "次の点と同じ高さにする"),
        btn("次と垂直", () => setPoint([nxp[0], p[1]]), "次の点と同じ横位置にする")),
      el("span", { class: "grp" },
        btn("X センターへ", () => toCentre("x"), "文字の幅の真ん中へ"),
        btn("Y センターへ", () => toCentre("y"), "高さ 350 へ")),
      el("span", { class: "grp" },
        btn("次との間に点を追加", addAfterSelected),
        (!g.fixed || vsel.k === "p") ? btn("この点を削除", deletePoint) : null,
        g.fixed && vsel.k === "p" ? btn(state.glyphs[selected].fixed.contours[vsel.ci][vsel.si][0] === "L" ? "入ってくる辺を曲線に" : "入ってくる辺を直線に", toggleCurve) : null),
    );
  }

  function fixGlyph() {
    const g = built[selected];
    const rd = (q) => [Math.round(q[0] * 100) / 100, Math.round(q[1] * 100) / 100];
    gs(selected).fixed = { w: g.w, contours: g.contours.map((segs) => segs.map((s) => [s[0], ...s.slice(1).map(rd)])) };
    setSel(null);
    editMode = "vertex";
    commit(); rebuild(); renderGlyphPanel(); renderModeSeg();
  }
  function unfixGlyph() {
    if (!confirm("固定を解除して、ルールの形に戻す？（固定してからの編集は消えるよ。戻すボタンで取り消せる）")) return;
    delete gs(selected).fixed;
    tidyGlyph(selected);
    setSel(null);
    commit(); rebuild(); renderGlyphPanel();
  }
  function clearEdits() {
    delete gs(selected).edits;
    delete gs(selected).noBaseEdits;
    tidyGlyph(selected);
    setSel(null);
    commit(); rebuild(); renderGlyphPanel();
  }
  function renderModeSeg() {
    for (const b of $("#editSeg").children) b.classList.toggle("on", b.dataset.m === editMode);
  }

  // ---- Corner popover ----
  let popCorner = null;
  function hidePop() { $("#pop").hidden = true; popCorner = null; }
  function showPop(k, ev) {
    popCorner = k;
    const pop = $("#pop"), g = built[selected], C = M.makeCtx(state.global);
    const ovs = (state.glyphs[selected] || {}).corners || [];
    const cur = k.override !== null ? ovs[k.override] : null;
    const curMode = cur ? cur.mode : "auto";
    pop.innerHTML = "";
    pop.append(el("div", { class: "ttl" }, `${k.hole ? "穴の角" : "外側の角"} (${r1(k.x)}, ${r1(k.y)})`),
      el("div", { class: "sub" }, `ルールでは ${r1(k.auto)} / いまは ${r1(k.applied || 0)}`));
    const opts = [
      ["auto", `ルールどおり（${r1(k.auto)}）`],
      ["none", "面取りしない"],
      ["body", `外側の角の大きさ（${C.CO}）`],
      ["small", `小さい角の大きさ（${C.CS}）`],
      ["counter", `穴の角の大きさ（${C.CI}）`],
    ];
    for (const [m, label] of opts) {
      pop.append(el("button", { class: curMode === m ? "cur" : "", onclick: () => setCorner(k, m) }, label));
    }
    const num = el("input", { type: "number", min: 0, max: 400, step: 1, value: cur && cur.mode === "value" ? cur.value : Math.round(k.applied || k.auto || 0) });
    const row = el("div", { class: "row" }, el("span", {}, "数値："), num,
      el("button", { style: "width:auto;display:inline-block", class: curMode === "value" ? "cur" : "", onclick: () => setCorner(k, "value", +num.value) }, "決定"));
    num.addEventListener("keydown", (e) => { if (e.key === "Enter") setCorner(k, "value", +num.value); });
    pop.append(row);
    const wrap = $("#canvasWrap").getBoundingClientRect();
    pop.hidden = false;
    let x = ev.clientX - wrap.left + 14, y = ev.clientY - wrap.top - 10;
    x = Math.min(x, wrap.width - pop.offsetWidth - 6);
    y = Math.min(y, wrap.height - pop.offsetHeight - 6);
    pop.style.left = Math.max(6, x) + "px";
    pop.style.top = Math.max(6, y) + "px";
  }

  function setCorner(k, mode, value) {
    const g = gs(selected), w = built[selected].w || 1;
    g.corners = g.corners || [];
    if (k.override !== null) g.corners.splice(k.override, 1);
    if (mode !== "auto") g.corners.push({ x: Math.round(k.x / w * 100000) / 100000, y: Math.round(k.y * 1000) / 1000, hole: k.hole, mode, value: value || 0 });
    tidyGlyph(selected);
    hidePop();
    commit();
    rebuild();
    renderOverrideList();
  }

  // ---- Panels ----
  function paramRow({ label, help, min, max, step, value, def, onInput, onCommit }) {
    const range = el("input", { type: "range", min, max, step, value });
    const num = el("input", { type: "number", min, max, step, value });
    const row = el("div", { class: "prm" });
    const reset = el("button", { class: "reset", title: "初期値に戻す" }, "↺");
    const mark = () => row.classList.toggle("changed", Math.abs(+num.value - def) > 1e-9);
    range.addEventListener("input", () => { num.value = range.value; mark(); onInput(+range.value); });
    num.addEventListener("input", () => { if (num.value === "" || isNaN(+num.value)) return; range.value = num.value; mark(); onInput(+num.value); });
    range.addEventListener("change", onCommit);
    num.addEventListener("change", onCommit);
    reset.addEventListener("click", () => { num.value = range.value = def; mark(); onInput(def); onCommit(); });
    row.append(el("div", { class: "top" }, el("label", {}, label), num, reset), range);
    if (help) row.append(el("div", { class: "help" }, help));
    mark();
    return row;
  }

  function renderGlobalPanel() {
    const box = $("#globalParams");
    box.innerHTML = "";
    for (const p of M.GLOBAL_PARAMS) {
      if (p.bool) {
        const cb = el("input", { type: "checkbox" });
        cb.checked = !!+state.global[p.key];
        cb.addEventListener("change", () => { state.global[p.key] = cb.checked ? 1 : 0; commit(); renderGlyphPanel(); });
        const row = el("div", { class: "prm" }, el("div", { class: "top" }, el("label", {}, cb, " ", p.label)));
        if (p.help) row.append(el("div", { class: "help" }, p.help));
        box.append(row);
        continue;
      }
      box.append(paramRow({
        label: p.label, help: p.help, min: p.min, max: p.max, step: p.step, value: state.global[p.key], def: p.def,
        onInput: (v) => { state.global[p.key] = v; changed(); }, onCommit: commit,
      }));
    }
  }

  function renderSpacingPanel() {
    for (const b of $("#modeSeg").children) b.classList.toggle("on", b.dataset.mode === state.spacing.mode);
    const mono = state.spacing.mode === "mono";
    $("#modeNote").textContent = mono
      ? "全部の文字が同じ送り幅になるよ。形は幅の真ん中に置かれる（文字ごとの左右余白の調整は、左右に寄せる量として効く）。"
      : "文字ごとの幅 ＋ 左右の余白で送り幅が決まるよ。";
    const box = $("#monoRow");
    box.innerHTML = "";
    // Where the side bearings are measured from
    const fitSel = el("select", {},
      el("option", { value: "ink" }, "アウトラインの左右の端から"),
      el("option", { value: "box" }, "形の箱（形の幅）の端から"));
    fitSel.value = state.spacing.fit === "box" ? "box" : "ink";
    fitSel.addEventListener("change", () => { state.spacing.fit = fitSel.value; changed(); commit(); renderSpacingPanel(); });
    box.append(el("div", { class: "prm" }, el("div", { class: "top" }, el("label", {}, "余白の測りかた")), fitSel,
      el("div", { class: "help" }, "アウトライン：実際に描かれた形の端に余白をつける（& みたいに箱が広い文字もぴったり）")));
    if (state.spacing.fit !== "box") {
      const dg = el("input", { type: "checkbox" });
      dg.checked = !!+state.spacing.fit_digits;
      dg.addEventListener("change", () => { state.spacing.fit_digits = dg.checked ? 1 : 0; changed(); commit(); });
      box.append(el("div", { class: "prm" }, el("div", { class: "top" }, el("label", {}, dg, " 数字もアウトラインに合わせる")),
        el("div", { class: "help" }, "オフ：数字は形の箱のまま（全部同じ送り幅で、表の数字がそろう）")));
    }
    if (mono) {
      box.append(paramRow({ label: "等幅の送り幅", min: 300, max: 1000, step: 1, value: state.spacing.mono_width, def: 600,
        onInput: (v) => { state.spacing.mono_width = v; changed(); }, onCommit: commit }));
      const cb = el("input", { type: "checkbox" });
      cb.checked = !!+state.spacing.kern_in_mono;
      const help = el("div", { class: "help" });
      const say = () => { help.textContent = cb.checked ? "オン：組み合わせによっては幅がずれるよ" : "オフ：カーニングはフォントに入らない（表の設定は残る）"; };
      cb.addEventListener("change", () => { state.spacing.kern_in_mono = cb.checked ? 1 : 0; say(); changed(); commit(); });
      say();
      box.append(el("div", { class: "prm" }, el("div", { class: "top" }, el("label", {}, cb, " 等幅でもカーニングを入れる")), help));
    }
    const kb = $("#kernAutoRows");
    kb.innerHTML = "";
    const kr = (key, label, min, max, step, def, help) => paramRow({ label, help, min, max, step, value: state.spacing[key], def,
      onInput: (v) => { state.spacing[key] = v; changed(); }, onCommit: commit });
    kb.append(
      kr("kern_strength", "自動カーニングの強さ", 0, 2, 0.05, 1, "1 = 標準。0 で自動の行は全部 0"),
      kr("kern_max", "詰める量の上限 (×H と H の字間)", 0, 2, 0.05, 1, "いちばん詰めても、H と H の間の何倍まで"),
      kr("kern_min_gap", "いちばん近い所の隙間 (×H と H の字間)", 0, 1, 0.05, 0.3, "詰めても、これより近づかない"));
    renderKernTable();
  }

  function renderInfoPanel() {
    $("#fFamily").value = state.font.family;
    $("#fStyle").value = state.font.style;
    $("#fVersion").value = state.font.version;
  }

  function triSelect(name, flag, labels) {
    const v = (state.glyphs[name] || {})[flag];
    const def = M.flagOf({ glyphs: {} }, name, flag);
    const sel = el("select", {},
      el("option", { value: "" }, `ルールどおり（${def ? labels[0] : labels[1]}）`),
      el("option", { value: "1" }, labels[0]),
      el("option", { value: "0" }, labels[1]));
    sel.value = v === undefined ? "" : v ? "1" : "0";
    sel.addEventListener("change", () => {
      const g = gs(name);
      if (sel.value === "") delete g[flag]; else g[flag] = sel.value === "1";
      tidyGlyph(name);
      commit();
    });
    return sel;
  }

  function renderGlyphPanel() {
    const pane = $("#glyphPane"), n = selected, d = M.DEFS[n];
    pane.innerHTML = "";
    pane.append(el("h2", {}, `「${M.labelOf(n)}」の設定`),
      el("div", { class: "note" }, "この文字だけ全体のルールと違う設定にできるよ。角の面取りは、左の大きな絵の点をクリック。"));
    const p = M.glyphParams(state, n);
    const keys = Object.keys(d.params);
    const fixed = !!(state.glyphs[n] || {}).fixed;
    if (n !== "space") {
      pane.append(el("h2", {}, "頂点の編集"), el("div", { id: "editInfo" }));
      renderEditInfo();
    }
    if (fixed) pane.append(el("div", { class: "note" }, "固定中だから、形のパラメータ・面取り・全体のルールはこの文字には効かないよ（左右の余白は効く）。"));
    if (keys.length && !fixed) {
      pane.append(el("h2", {}, "形のパラメータ"));
      for (const k of keys) {
        const spec = d.params[k];
        if (spec.options) {
          const sel = el("select", {}, ...spec.options.map(([v, l]) => el("option", { value: v }, l)));
          sel.value = p[k];
          sel.addEventListener("change", () => { const g = gs(n); g.params = g.params || {}; g.params[k] = sel.value; if (sel.value === spec.def) delete g.params[k]; tidyGlyph(n); commit(); });
          pane.append(el("div", { class: "prm" }, el("div", { class: "top" }, el("label", {}, spec.label), sel)));
          continue;
        }
        pane.append(paramRow({
          label: spec.label, min: spec.min, max: spec.max, step: spec.step, value: p[k], def: spec.def,
          onInput: (v) => { const g = gs(n); g.params = g.params || {}; g.params[k] = v; changed(); },
          onCommit: () => { const g = gs(n); if (g.params && Math.abs(g.params[k] - spec.def) < 1e-9) delete g.params[k]; tidyGlyph(n); commit(); },
        }));
      }
    }
    if (!fixed && n !== "space") {
      pane.append(el("h2", {}, "足した棒"), el("div", { id: "barList" }));
      renderBarList();
      pane.append(el("h2", {}, "ステンシル線"), el("div", { id: "stencilList" }));
      renderStencilList();
    }
    pane.append(el("h2", {}, "幅と余白"));
    const g0 = state.glyphs[n] || {};
    const spaceNote = n === "space" ? "スペースの幅は「全体のルール」で決めて、ここで足し引きする。" : null;
    if (spaceNote) pane.append(el("div", { class: "note" }, spaceNote));
    const metric = (key, label, min, max) => paramRow({
      label, min, max, step: 1, value: g0[key] || 0, def: 0,
      onInput: (v) => { gs(n)[key] = v; changed(); }, onCommit: () => { tidyGlyph(n); commit(); },
    });
    if (!fixed) pane.append(metric("width", "形の幅を足し引き", -300, 300));
    if (n !== "space") {
      pane.append(metric("lsb", "左の余白を足し引き", -200, 300), metric("rsb", "右の余白を足し引き", -200, 300));
      pane.append(el("h2", {}, "文字ぜんたいの位置"),
        el("div", { class: "note" }, "形はそのままで、文字ぜんたいを動かすよ。左右は文字送り（幅）は変わらず、中で形だけずれる。"),
        metric("offX", "左右に移動（＋で右）", -300, 300), metric("offY", "上下に移動（＋で上）", -400, 400),
        paramRow({
          label: "大きさ (%)", min: 30, max: 200, step: 1, value: g0.scale || 100, def: 100,
          help: "左下（形の左端・ベースライン）を中心に拡大縮小。線の太さも一緒に変わって、送り幅は形の幅に合わせて変わる",
          onInput: (v) => { gs(n).scale = v; changed(); }, onCommit: () => { tidyGlyph(n); commit(); },
        }));
      glyphKernSection(pane, n);
    }
    if (n !== "space" && !fixed) {
      pane.append(el("h2", {}, "面取りのクラス"));
      pane.append(el("div", { class: "prm" }, el("div", { class: "top" }, el("label", {}, "この文字の面取り")),
        triSelect(n, "noChamfer", ["しない", "する"])));
      pane.append(el("div", { class: "prm" }, el("div", { class: "top" }, el("label", {}, "穴の角")),
        triSelect(n, "plainCounters", ["面取りしない", "面取りする"])));
      pane.append(el("h2", {}, "個別に設定した角"), el("div", { id: "ovList" }));
      renderOverrideList();
    }
    pane.append(el("div", { style: "margin-top:18px" },
      el("button", { onclick: () => { delete state.glyphs[n]; commit(); renderGlyphPanel(); } }, "この文字の設定を全部元に戻す")));
  }

  function renderEditInfo() {
    const box = $("#editInfo");
    if (!box) return;
    box.innerHTML = "";
    const g = built[selected] || {}, st = state.glyphs[selected] || {};
    if (st.fixed) {
      box.append(el("div", { class: "note" }, "この文字は固定中。できあがりの形（面取り・丸みを含む）を自由に編集できるよ。全体のルールを変えても、この文字は変わらない。"),
        el("button", { onclick: unfixGlyph }, "固定を解除してルールの形に戻す"));
      return;
    }
    const n = (st.edits || []).length, lost = g.lostEdits || [];
    box.append(el("div", { class: "note" }, n
      ? `面取り前の形に ${n} 件の編集をしてるよ。面取りと丸みはそのあと自動でかかる。` + (lost.length ? `（${lost.length} 件は点が見つからなくて効いてない）` : "")
      : "「頂点を編集」に切りかえると、面取り前の形の点を足す・消す・動かすができるよ。"));
    if (lost.length) box.lastChild.classList.add("warn");
    const row = el("div", { style: "display:flex;gap:6px;flex-wrap:wrap" });
    if (n || st.noBaseEdits) row.append(el("button", { onclick: clearEdits }, "頂点の編集を全部取り消す"));
    row.append(el("button", { onclick: () => { if (confirm("できあがりの形で固定する？ 固定すると全体のルールを変えても、この文字は変わらなくなるよ。")) fixGlyph(); } }, "固定して、できあがりの形を自由に編集"));
    box.append(row);
  }

  // ---- Bars added to a glyph (rule parts: thickness follows the bar / stem rules) ----
  function renderBarList() {
    const box = $("#barList");
    if (!box) return;
    box.innerHTML = "";
    const n = selected, bars = (state.glyphs[n] || {}).bars || [];
    const g = built[n] || { w: 0 }, C = M.makeCtx(state.global);
    box.append(el("div", { class: "note" }, `太さは自動（横棒 ${r1(C.H)}・縦棒 ${r1(C.S)}）。全体の太さを変えると一緒に変わって、面取りと丸みもかかるよ。`));
    const num = (b, key, label, ph) => {
      const i = el("input", { type: "number", step: 1, value: b[key] === null || b[key] === undefined ? "" : b[key], placeholder: ph || "" });
      i.addEventListener("input", () => { b[key] = i.value === "" ? null : +i.value; changed(); });
      i.addEventListener("change", commit);
      return el("label", { style: "display:inline-flex;gap:4px;align-items:center;margin:0 8px 4px 0;font-size:12px" }, label, i);
    };
    const count = { h: 0, v: 0 };
    bars.forEach((b, k) => {
      const no = ++count[b.type === "h" ? "h" : "v"];
      const card = el("div", { style: "border:1px solid var(--line);border-radius:8px;padding:8px;margin-bottom:8px" });
      const del = el("button", { class: "reset", onclick: () => { bars.splice(k, 1); tidyGlyph(n); commit(); renderBarList(); } }, "削除");
      if (b.type === "h") {
        const sel = el("select", {}, ...M.BAR_LEVELS.concat([["custom", "数値で指定"]]).map(([v, l]) => el("option", { value: v }, l)));
        sel.value = b.level || "center";
        sel.addEventListener("change", () => { b.level = sel.value; if (b.level === "custom" && (b.y === null || b.y === undefined)) b.y = Math.round(M.YM - C.H / 2); commit(); renderBarList(); });
        card.append(el("div", { style: "display:flex;gap:6px;align-items:center;margin-bottom:6px" }, el("b", {}, `横棒 ${no}`), sel, el("span", { style: "flex:1" }), del));
        if (b.level === "custom") card.append(num(b, "y", "下端"));
        card.append(num(b, "x0", "左端"), num(b, "x1", "右端", `幅 ${r1(g.w)}`));
      } else {
        card.append(el("div", { style: "display:flex;gap:6px;align-items:center;margin-bottom:6px" }, el("b", {}, `縦棒 ${no}`), el("span", { style: "flex:1" }), del));
        card.append(num(b, "x", "左端"), num(b, "y0", "下端"), num(b, "y1", "上端", "700"));
      }
      box.append(card);
    });
    const add = (b) => { const st = gs(n); st.bars = (st.bars || []).concat([b]); commit(); renderBarList(); };
    box.append(el("div", { style: "display:flex;gap:6px" },
      el("button", { onclick: () => add({ type: "h", level: "center", x0: 0, x1: null }) }, "＋ 横棒"),
      el("button", { onclick: () => add({ type: "v", x: Math.round((g.w - C.S) / 2), y0: 0, y1: null }) }, "＋ 縦棒")));
  }

  // ---- Stencil lines ----
  // Parts of the stencil panel that depend on the built glyph (updated on every rebuild)
  function refreshStencilInfo() {
    const opt = $("#stAutoOpt"), warn = $("#stHoles"), g = built[selected];
    if (!opt || !g) return;
    const on = !!+state.global.stencil_auto;
    opt.textContent = `全体のルールどおり（${on ? (g.stencilAuto ? "入る" : "入らない") : "全体のルールがオフ"}）`;
    warn.textContent = g.holesLeft ? `切ったあとも穴が ${g.holesLeft} つ残ってるよ（抜け落ちる部分がある）。線を足すか位置を変えてね。` : "";
  }
  function renderStencilList() {
    const box = $("#stencilList");
    if (!box) return;
    box.innerHTML = "";
    const n = selected, list = (state.glyphs[n] || {}).stencils || [];
    const g = built[n] || { w: 0 }, C = M.makeCtx(state.global);
    box.append(el("div", { class: "note" }, `線にそって文字を切るよ。隙間は全体のルール（いま ${C.GAP}）。編集画面にオレンジの点線で出る。`));
    // The global rule for this glyph
    const cur = (state.glyphs[n] || {}).stencilAuto;
    const sel = el("select", {},
      el("option", { value: "", id: "stAutoOpt" }, ""),
      el("option", { value: "0" }, "全体のルールの線を使わない"),
      el("option", { value: "1" }, "全体のルールの線を使う（穴がなくても）"));
    sel.value = cur === undefined ? "" : cur ? "1" : "0";
    sel.addEventListener("change", () => {
      const s0 = gs(n);
      if (sel.value === "") delete s0.stencilAuto; else s0.stencilAuto = sel.value === "1";
      tidyGlyph(n); commit();
    });
    box.append(el("div", { class: "prm" }, el("div", { class: "top" }, el("label", {}, "全体のルールの線")), sel),
      el("div", { class: "warn", id: "stHoles", style: "margin-bottom:8px" }));
    refreshStencilInfo();
    const num = (o, key, label, ph, w) => {
      const i = el("input", { type: "number", step: 1, value: o[key] === null || o[key] === undefined ? "" : o[key], placeholder: ph || "", style: w ? `width:${w}px` : "" });
      i.addEventListener("input", () => { o[key] = i.value === "" ? null : +i.value; changed(); });
      i.addEventListener("change", commit);
      return el("label", { style: "display:inline-flex;gap:4px;align-items:center;margin:0 8px 4px 0;font-size:12px" }, label, i);
    };
    list.forEach((st, k) => {
      const card = el("div", { style: "border:1px solid var(--line);border-radius:8px;padding:8px;margin-bottom:8px" });
      const del = el("button", { class: "reset", onclick: () => { list.splice(k, 1); tidyGlyph(n); commit(); renderStencilList(); } }, "削除");
      const preset = (label, ang) => el("button", { class: "reset", onclick: () => { st.angle = ang; commit(); renderStencilList(); } }, label);
      card.append(el("div", { style: "display:flex;gap:4px;align-items:center;margin-bottom:6px;flex-wrap:wrap" },
        el("b", {}, `線 ${k + 1}`), preset("縦", 0), preset("横", 90), preset("／", 30), preset("＼", -30), el("span", { style: "flex:1" }), del));
      card.append(num(st, "x", "中心 X"), num(st, "y", "中心 Y", "350"), num(st, "angle", "角度°"),
        num(st, "len", "長さ", "全部"), num(st, "gap", "隙間", String(C.GAP)));
      box.append(card);
    });
    const add = (st) => { const s0 = gs(n); s0.stencils = (s0.stencils || []).concat([st]); commit(); renderStencilList(); };
    box.append(el("div", { style: "display:flex;gap:6px" },
      el("button", { onclick: () => add({ x: Math.round(g.w / 2), y: null, angle: 0, len: null, gap: null }) }, "＋ 縦の線"),
      el("button", { onclick: () => add({ x: Math.round(g.w / 2), y: null, angle: 90, len: null, gap: null }) }, "＋ 横の線")));
    box.append(el("div", { class: "note" }, "角度は縦が 0°、右に傾けるとプラス、横は 90°。長さを入れると、中心からその長さの分だけ切る（一部の線だけ切りたいとき）。"));
  }

  const MODE_LABEL = { none: "面取りしない", body: "外側の角の大きさ", small: "小さい角の大きさ", counter: "穴の角の大きさ", value: "数値" };
  function renderOverrideList() {
    const box = $("#ovList");
    if (!box) return;
    box.innerHTML = "";
    const g = built[selected] || { unmatched: [], w: 1 }, ovs = (state.glyphs[selected] || {}).corners || [];
    if (!ovs.length) { box.append(el("div", { class: "note" }, "まだないよ。")); return; }
    ovs.forEach((o, i) => {
      const lost = g.unmatched.includes(i);
      const text = `${o.hole ? "穴" : "外"} (${r1(o.x * (g.w || 1))}, ${r1(o.y)}) → ${MODE_LABEL[o.mode]}${o.mode === "value" ? " " + o.value : ""}` +
        (lost ? "（この角が見つからない）" : "");
      box.append(el("div", { class: "ovl" + (lost ? " lost" : "") }, el("span", {}, text),
        el("button", { class: "reset", onclick: () => { gs(selected).corners.splice(i, 1); tidyGlyph(selected); commit(); rebuild(); renderOverrideList(); } }, "削除")));
    });
  }

  // ---- Kerning ----
  const PRESET = M.KERN_PAIRS;
  // Kerning options from the spacing settings
  const kernOpt = () => ({ strength: +state.spacing.kern_strength, maxKern: +state.spacing.kern_max, minGap: +state.spacing.kern_min_gap });
  // The value a row puts into the font: measured from the shapes when the row is automatic
  function kernValue(k) {
    if (!k.auto) return +k.v || 0;
    const a = M.glyphForChar(k.l || ""), b = M.glyphForChar(k.r || "");
    return a && b ? M.autoKern(built, a, b, kernOpt()) + (+k.adj || 0) : 0;
  }
  // ---- Kerning rows (shared by the spacing tab, the glyph panel and the preview) ----
  // Every live row registers a refresh function per list, so values follow rebuilds and edits made elsewhere
  const kernLists = {};
  const autoPart = (k) => {
    const a = M.glyphForChar(k.l || ""), b = M.glyphForChar(k.r || "");
    return a && b ? M.autoKern(built, a, b, kernOpt()) : 0;
  };
  // The row of the kerning table a glyph pair uses (the first one wins)
  const kernRowFor = (a, b) => state.kerning.find((k) => M.glyphForChar(k.l || "") === a && M.glyphForChar(k.r || "") === b);
  function kernWarn(k) {
    const a = M.glyphForChar(k.l || ""), b = M.glyphForChar(k.r || "");
    if (!k.l || !k.r) return "2 文字入れてね";
    if (!a || !b) return "フォントにない文字";
    if (kernRowFor(a, b) !== k) return "同じ組み合わせが上にある（上が使われる）";
    return "";
  }
  function kernRowEl(k, onStructure) {
    const a = el("input", { type: "text", maxlength: 1, value: k.l || "", class: "kc", title: "左の文字" });
    const b = el("input", { type: "text", maxlength: 1, value: k.r || "", class: "kc", title: "右の文字" });
    const au = el("input", { type: "checkbox", title: "形から自動で計算する（形を変えると値も追従）。自動のときの数字は、自動の値への足し引き" });
    const pv = el("span", { class: "pv kpv" });
    if (currentFace) pv.style.fontFamily = `"${currentFace.family}"`;
    const range = el("input", { type: "range", min: -300, max: 150, step: 1 });
    const num = el("input", { type: "number", min: -400, max: 400, step: 1 });
    const info = el("span", { class: "kinfo" });
    const warn = el("span", { class: "warn" });
    const own = () => (k.auto ? +k.adj || 0 : +k.v || 0);
    const refresh = () => {
      pv.textContent = (k.l || "") + (k.r || "");
      au.checked = !!k.auto;
      if (document.activeElement !== a) a.value = k.l || "";
      if (document.activeElement !== b) b.value = k.r || "";
      if (document.activeElement !== num) num.value = own();
      if (document.activeElement !== range) range.value = own();
      num.classList.toggle("auto", !!k.auto);
      if (k.auto) { const base = autoPart(k); info.textContent = `自動 ${base} ＋ 調整 ${own()} ＝ ${base + own()}`; }
      else info.textContent = `手動 ${own()}`;
      warn.textContent = kernWarn(k);
    };
    const set = (v) => {
      if (k.auto) { if (v) k.adj = v; else delete k.adj; } else k.v = v;
      changed(); refreshKernRows();
    };
    range.addEventListener("input", () => { num.value = range.value; set(+range.value); });
    num.addEventListener("input", () => { range.value = num.value; set(+num.value || 0); });
    for (const x of [range, num]) x.addEventListener("change", () => commit());
    au.addEventListener("change", () => {
      // Switching keeps the total: auto -> manual takes the current value, manual -> auto starts with no extra
      if (au.checked) { k.auto = true; delete k.adj; } else { k.v = kernValue(k); delete k.auto; delete k.adj; }
      changed(); commit(); refreshKernRows();
    });
    for (const [x, key] of [[a, "l"], [b, "r"]]) {
      x.addEventListener("input", () => { k[key] = x.value; changed(); refreshKernRows(); });
      x.addEventListener("change", () => { commit(); onStructure && onStructure(); });
    }
    const del = el("button", { class: "reset", onclick: () => {
      const i = state.kerning.indexOf(k);
      if (i >= 0) state.kerning.splice(i, 1);
      changed(); commit(); onStructure && onStructure();
    } }, "削除");
    const row = el("div", { class: "krow" },
      el("div", { class: "kl1" }, a, b, pv, el("label", { class: "kauto" }, au, "自動"), del),
      el("div", { class: "kl2" }, range, num),
      el("div", { class: "kl3" }, info, warn));
    refresh();
    return { row, refresh };
  }
  // Fill a container with rows; name keeps one refresh list per container
  function fillKernList(name, box, rows) {
    box.innerHTML = "";
    kernLists[name] = rows.map((k) => {
      const r = kernRowEl(k, kernStructureChanged);
      box.append(r.row);
      return r.refresh;
    });
  }
  function refreshKernRows() {
    for (const n in kernLists) for (const f of kernLists[n]) f();
    refreshKernPop();
  }
  // Rows were added, removed or got other letters: redraw both lists
  function kernStructureChanged() { renderKernTable(); renderGlyphKern(); }
  function renderKernTable() { fillKernList("table", $("#kernBody"), state.kerning); }
  // Called after each rebuild (automatic values follow the shapes)
  function refreshKernWarnings() { refreshKernRows(); }

  // Kerning pairs of the selected glyph (right panel)
  const charOf = (n) => { const u = M.unicodesOf(n); return u && u.length ? String.fromCodePoint(u[0]) : ""; };
  function renderGlyphKern() {
    const box = $("#gKernList");
    if (!box) return;
    const n = selected;
    const rows = state.kerning.filter((k) => M.glyphForChar(k.l || "") === n || M.glyphForChar(k.r || "") === n);
    fillKernList("glyph", box, rows);
    if (!rows.length) box.append(el("div", { class: "note" }, "この文字の組み合わせはまだないよ。"));
  }
  function glyphKernSection(pane, n) {
    const ch = charOf(n);
    if (!ch || ch === " ") return;
    const add = (side) => {
      const k = side === "l" ? { l: ch, r: "", v: 0, auto: true } : { l: "", r: ch, v: 0, auto: true };
      state.kerning.push(k);
      commit(); kernStructureChanged();
      // Put the cursor in the partner's box
      const rows = $("#gKernList").querySelectorAll(".krow"), last = rows[rows.length - 1];
      if (last) last.querySelectorAll(".kc")[side === "l" ? 1 : 0].focus();
    };
    pane.append(el("h2", {}, "カーニング（この文字の組み合わせ）"),
      el("div", { class: "note" }, "相手の文字を入れてね。「自動」のときのスライダーは、自動の値への足し引き。プレビューの文字の間をクリックしても調整できるよ。"),
      el("div", { id: "gKernList" }),
      el("div", { style: "display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 4px" },
        el("button", { onclick: () => add("l") }, `＋「${ch}」の右に来る文字`),
        el("button", { onclick: () => add("r") }, `＋「${ch}」の左に来る文字`)));
    renderGlyphKern();
  }

  // ---- Kerning in the preview: click between two letters, then adjust ----
  let kSel = null;            // {node, off, l, r}
  let kCommitTimer = 0;
  function openKernPop(node, off) {
    const t = node.textContent, l = t[off - 1], r = t[off];
    if (!l || !r || !M.glyphForChar(l) || !M.glyphForChar(r)) { closeKernPop(); return; }
    kSel = { node, off, l, r };
    refreshKernPop();
  }
  function closeKernPop() { kSel = null; $("#kpop").hidden = true; $("#kcaret").hidden = true; }
  function placeKernCaret() {
    if (!kSel || !kSel.node.isConnected) return;
    // The box of the left letter: the caret goes on its right edge, at full letter height
    const rg = document.createRange();
    rg.setStart(kSel.node, kSel.off - 1); rg.setEnd(kSel.node, kSel.off);
    const rects = rg.getClientRects(), rc = rects[rects.length - 1] || rg.getBoundingClientRect();
    const car = $("#kcaret"), pop = $("#kpop");
    car.hidden = false;
    Object.assign(car.style, { left: `${rc.right - 1}px`, top: `${rc.top}px`, height: `${Math.max(rc.height, 20)}px` });
    pop.style.left = `${Math.max(8, Math.min(rc.right - 140, innerWidth - 290))}px`;
    // Below the letters, or above them when there is no room
    const ph = pop.offsetHeight || 160;
    pop.style.top = `${rc.bottom + 8 + ph < innerHeight ? rc.bottom + 8 : Math.max(8, rc.top - ph - 8)}px`;
  }
  function refreshKernPop() {
    const pop = $("#kpop");
    if (!kSel) return;
    const a = M.glyphForChar(kSel.l), b = M.glyphForChar(kSel.r), k = kernRowFor(a, b);
    pop.hidden = false;
    pop.innerHTML = "";
    const auto = k ? !!k.auto : true;
    const base = auto ? M.autoKern(built, a, b, kernOpt()) : 0, extra = k ? (auto ? +k.adj || 0 : +k.v || 0) : 0;
    const total = k ? kernValue(k) : base;
    const notes = [];
    if (!$("#kernOn").checked) notes.push("プレビューの「カーニング」がオフになってるよ");
    if (state.spacing.mode === "mono" && !+state.spacing.kern_in_mono) notes.push("等幅モードではカーニングがフォントに入らない設定だよ");
    const pv = el("span", { class: "pv" }, kSel.l + kSel.r);
    if (currentFace) pv.style.fontFamily = `"${currentFace.family}"`;
    const btn = (label, d) => el("button", { onclick: () => adjustPair(d) }, label);
    pop.append(
      el("div", { class: "khead" }, pv, el("span", { class: "ktot" }, `${total}`), el("button", { class: "reset", onclick: closeKernPop }, "閉じる")),
      el("div", { class: "note" }, k ? (auto ? `自動 ${base} ＋ 調整 ${extra}` : `手動の値`) : `まだ表にない組み合わせ（押すと自動 ${base} の行ができる）`),
      el("div", { class: "kbtns" }, btn("−10", -10), btn("−1", -1), btn("＋1", 1), btn("＋10", 10),
        el("button", { onclick: () => adjustPair(null), disabled: k && extra ? null : "" }, auto ? "調整を 0 に" : "0 に")),
      el("div", { class: "note" }, "← → キーでも調整（Shift で 10）。マイナスで詰まる。"),
      ...notes.map((t) => el("div", { class: "warn" }, t)));
    placeKernCaret();
  }
  // d: amount to add (null = clear the extra); creates an automatic row when the pair is not in the table yet
  function adjustPair(d) {
    if (!kSel) return;
    const a = M.glyphForChar(kSel.l), b = M.glyphForChar(kSel.r);
    let k = kernRowFor(a, b), made = false;
    if (!k) { k = { l: kSel.l, r: kSel.r, v: 0, auto: true }; state.kerning.push(k); made = true; }
    if (k.auto) { const v = d === null ? 0 : (+k.adj || 0) + d; if (v) k.adj = v; else delete k.adj; }
    else k.v = d === null ? 0 : (+k.v || 0) + d;
    changed();
    clearTimeout(kCommitTimer);
    kCommitTimer = setTimeout(commit, 500);
    if (made) kernStructureChanged(); else refreshKernRows();
  }

  function renderAllPanels() {
    renderGlobalPanel();
    renderSpacingPanel();
    renderInfoPanel();
    renderGlyphPanel();
  }

  // ---- Files ----
  function download(bytes, name, type) {
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    const a = el("a", { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  const fileBase = () => `${(state.font.family || "MECHMODEL").replace(/[^\w.-]+/g, "")}-${(state.font.style || "Regular").replace(/[^\w.-]+/g, "")}`;

  function exportFont(kind) {
    const errs = M.ORDER.filter((n) => built[n].error);
    if (errs.length && !confirm(`形を作れない文字があるよ（${errs.map(M.labelOf).join(" ")}）。その文字は空のまま書き出す？`)) return;
    try {
      const spec = fontSpec();
      const bytes = kind === "otf" ? F.makeOTF(spec) : F.makeTTF(spec);
      download(bytes, `${fileBase()}.${kind}`, kind === "otf" ? "font/otf" : "font/ttf");
      $("#status").textContent = `${fileBase()}.${kind} を書き出したよ`;
    } catch (e) {
      alert("書き出しに失敗: " + (e.message || e));
    }
  }

  // ---- Wiring ----
  function wire() {
    for (const b of $("#editSeg").children) {
      b.onclick = () => { editMode = b.dataset.m; setSel(null); hidePop(); renderModeSeg(); renderCanvas(); renderVtxBar(); };
    }
    $("#canvas").addEventListener("click", (e) => {
      if (editMode === "vertex" && e.target === $("#canvas") && vsel) { setSel(null); renderCanvas(); renderVtxBar(); }
    });
    $("#undo").onclick = undo;
    $("#redo").onclick = redo;
    document.addEventListener("keydown", (e) => {
      // Text fields keep their own text undo; everywhere else (sliders, number boxes, selects) undoes the edit
      const t = e.target;
      const textField = t.tagName === "TEXTAREA" || (t.tagName === "INPUT" && t.type === "text");
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.code === "KeyZ" && !textField) {
        e.preventDefault();
        if (t.blur && t !== document.body) t.blur();
        e.shiftKey ? redo() : undo();
      }
      if ((e.metaKey || e.ctrlKey) && e.code === "KeyY" && !textField) { e.preventDefault(); redo(); }
      if (kSel && !typing0(t) && !e.metaKey && !e.ctrlKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        adjustPair((e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1));
        return;
      }
      if (e.key === "Escape" && kSel) closeKernPop();
      if (e.key === "Escape") { hidePop(); if (vsel) { setSel(null); renderCanvas(); renderVtxBar(); } }
      const typing = t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA";
      if (editMode === "vertex" && vsel && !typing && !e.metaKey && !e.ctrlKey) {
        const step = e.shiftKey ? 10 : 1, mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
        if (mv) { e.preventDefault(); nudgeSelection(mv[0], mv[1]); }
        if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); deletePoint(); }
      }
    });
    document.addEventListener("click", (e) => { if (!$("#pop").contains(e.target)) hidePop(); });
    for (const b of $("#leftTabs").children) {
      b.onclick = () => {
        for (const x of $("#leftTabs").children) x.classList.toggle("on", x === b);
        for (const p of ["rules", "spacing", "info"]) $("#tab-" + p).hidden = p !== b.dataset.tab;
      };
    }
    for (const b of $("#modeSeg").children) {
      b.onclick = () => { state.spacing.mode = b.dataset.mode; commit(); renderSpacingPanel(); };
    }
    $("#kernAdd").onclick = () => { state.kerning.push({ l: "", r: "", v: 0, auto: true }); commit(); kernStructureChanged(); };
    $("#kernPreset").onclick = () => {
      // Common pairs as automatic rows; rows left at 0 by hand become automatic too
      const have = new Map(state.kerning.map((k) => [(k.l + k.r).toUpperCase(), k]));
      for (const p of PRESET) {
        const k = have.get(p);
        if (!k) state.kerning.push({ l: p[0], r: p[1], v: 0, auto: true });
        else if (!k.auto && !+k.v) k.auto = true;
      }
      changed(); commit(); kernStructureChanged();
    };
    $("#kernAllAuto").onclick = () => { for (const k of state.kerning) k.auto = true; changed(); commit(); kernStructureChanged(); };
    $("#kernClear").onclick = () => { if (!state.kerning.length || confirm("カーニングの行を全部消す？（戻すボタンで取り消せる）")) { state.kerning = []; changed(); commit(); kernStructureChanged(); } };
    // Preview: click between two letters to adjust that pair
    for (const id of ["#pvBig", "#pvSmall"]) $(id).addEventListener("click", (e) => {
      // Chrome / Safari: caretRangeFromPoint, Firefox: caretPositionFromPoint
      let node = null, off = 0;
      if (document.caretRangeFromPoint) {
        const rg = document.caretRangeFromPoint(e.clientX, e.clientY);
        if (rg) { node = rg.startContainer; off = rg.startOffset; }
      } else if (document.caretPositionFromPoint) {
        const cp = document.caretPositionFromPoint(e.clientX, e.clientY);
        if (cp) { node = cp.offsetNode; off = cp.offset; }
      }
      if (!node || node.nodeType !== 3) { closeKernPop(); return; }
      openKernPop(node, off);
      e.stopPropagation();
    });
    document.addEventListener("click", (e) => { if (kSel && !$("#kpop").contains(e.target)) closeKernPop(); });
    for (const x of ["#center", "#previewCard"]) $(x).addEventListener("scroll", placeKernCaret);
    addEventListener("resize", placeKernCaret);
    for (const [id, key] of [["#fFamily", "family"], ["#fStyle", "style"], ["#fVersion", "version"]]) {
      $(id).addEventListener("input", () => { state.font[key] = $(id).value; changed(); });
      $(id).addEventListener("change", commit);
    }
    $("#resetGlobal").onclick = () => { state.global = M.defaultState().global; commit(); renderGlobalPanel(); };
    $("#resetAll").onclick = () => { if (confirm("すべての設定を初期値に戻す？（戻すボタンで取り消せる）")) restoreFrom(M.defaultState()); };
    $("#saveJson").onclick = () => download(JSON.stringify(state, null, 2), `${fileBase()}-settings.json`, "application/json");
    $("#loadJson").onclick = () => $("#fileIn").click();
    $("#fileIn").onchange = async () => {
      const f = $("#fileIn").files[0];
      if (!f) return;
      try { restoreFrom(normalize(JSON.parse(await f.text()))); $("#status").textContent = `${f.name} を読みこんだよ`; }
      catch (e) { alert("読みこめなかった: " + (e.message || e)); }
      $("#fileIn").value = "";
    };
    $("#expOtf").onclick = () => exportFont("otf");
    $("#expTtf").onclick = () => exportFont("ttf");
    $("#previewText").addEventListener("input", renderPreview);
    $("#kernOn").addEventListener("change", renderPreview);
  }
  function restoreFrom(s) {
    undoStack.push(snapshot);
    redoStack.length = 0;
    restore(JSON.stringify(s));
  }

  wire();
  renderModeSeg();
  renderAllPanels();
  updateUndoButtons();
  rebuild();
  renderPreview();
  window.__mech = { get state() { return state; }, get built() { return built; }, select, fontSpec, setCorner, undo, redo, commit,
    setMode: (m) => { editMode = m; renderModeSeg(); renderCanvas(); renderVtxBar(); }, selectPoint: (s, add) => { if (add) { vmulti.push(s); vsel = s; } else setSel(s); renderCanvas(); renderVtxBar(); },
    makeParallel, matchLength, addIntersection, copyLength, pasteLength, alignOnLine, toCentre, mirrorPairs,
    setPoint, addAfterSelected, deletePoint, fixGlyph, toggleCurve };
})();
