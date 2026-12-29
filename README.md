# MechMechFontEditor

[日本語](README_ja.md)

A browser-based editor for **MECHMODEL**, a mechanical, chamfered display typeface.
Shapes are generated from rules (stroke weight, chamfers, curves, bar heights …), you can override
the rules anywhere you like, and the result is exported as a Mac-ready `.otf` or `.ttf`.

Everything runs locally in one HTML file — no server, no install, no network.

![Editor](docs/screenshot-main.png)

## Quick start

1. Download or clone this repository.
2. Open `index.html` in Chrome, Safari or Firefox.
3. Adjust, preview, then press **.otf を書き出す** / **.ttf を書き出す** (export .otf / .ttf).
4. Double-click the exported font on your Mac and choose “Install”.

Your work is saved automatically in the browser. Use **設定を保存 (.json)** / **設定を読みこむ**
to keep or share settings as a file.

## Features

**Global rules (left panel)**
- Stroke weight, bar weight, chamfer sizes (outer / small / counter), curve radii for cut ends,
  tips and inner corners, angle limits, widths, side bearings, space width.
- Stencil rule: automatically cut glyphs that have counters, with an adjustable line position and gap.

**Per glyph (right panel)**
- Shape parameters for each glyph (e.g. bar heights in 7 levels, Q tail, % rings, & style).
- Corner overrides: click a corner to set its chamfer (auto / none / body / small / counter / value).
- Vertex editing before chamfering, or “fix” the finished outline and edit it freely (curves included).
  Tools for multiple points: make parallel, match / copy / paste length, intersection point,
  align on a line, centre on X / Y, mirror.
- Extra bars and stencil lines that follow the global rules.
- Width, side bearings, whole-glyph move and scale.

**Spacing and kerning**
- Proportional or monospaced; side bearings measured from the outline or from the shape box.
- Kerning: common letter / symbol pairs are included by default and computed automatically from the
  shapes (they follow every change). Add a manual adjustment on top, set values per glyph, or click
  between two letters in the preview and use ← / →.

**Output**
- `.otf` (CFF) and `.ttf` (TrueType) with `kern` and GPOS kerning.
- ⌘Z / ⇧⌘Z undo and redo.

![Kerning in the preview](docs/screenshot-kerning.png)

## Project layout

| Path | What it is |
|---|---|
| `index.html` | The editor, bundled into one file (generated — do not edit by hand) |
| `src/core.js` | Glyph rules, outline building, chamfers, curves, automatic kerning |
| `src/defaults.js` | Default adjustments of each glyph (vertex edits, side bearings, position) |
| `src/sfnt.js` | OpenType writer (`.otf` / `.ttf`, kern + GPOS) |
| `src/app.js`, `src/app.html` | User interface |
| `vendor/` | Third-party libraries (MIT): opentype.js 1.3.4, polygon-clipping 0.15.7 |
| `tools/build.py` | Bundles `src/` and `vendor/` into `index.html` |
| `tests/smoke.js` | Builds every glyph and writes both font formats |

## Development

```sh
# after editing anything in src/
python3 tools/build.py      # regenerates index.html
node tests/smoke.js         # quick check (Node.js 18+)
```

While developing you can also open `src/app.html` directly; it loads the separate files.

## GitHub Pages

The editor is a static page, so it can be published as is: in the repository settings, open
**Pages**, choose “Deploy from a branch”, the default branch and `/ (root)`.

## License

[MIT](LICENSE). Bundled third-party code keeps its own license — see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
