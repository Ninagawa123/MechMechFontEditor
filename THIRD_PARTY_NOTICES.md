# Third-party notices

MechMechFontEditor bundles the following libraries (also inlined into `index.html`).
Their full license texts are in `vendor/`.

| Library | Version | License | File | License text |
|---|---|---|---|---|
| [opentype.js](https://github.com/opentypejs/opentype.js) | 1.3.4 | MIT | `vendor/opentype.min.js` | `vendor/LICENSE-opentype.js` |
| [polygon-clipping](https://github.com/mfogel/polygon-clipping) | 0.15.7 | MIT | `vendor/polygon-clipping.umd.min.js` | `vendor/LICENSE-polygon-clipping` |

opentype.js is used only to produce the CFF table of `.otf` files; polygon-clipping does the
boolean operations (union / difference) when outlines are built.
