# Mira — Personal

[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0--or--later-3DA639?style=flat-square)](LICENSE)
[![Release](https://img.shields.io/github/v/release/nazmuhd/mira?style=flat-square)](https://github.com/nazmuhd/mira/releases)
[![Runtime requests](https://img.shields.io/badge/runtime%20requests-zero-success?style=flat-square)](#)
[![pnpm](https://img.shields.io/badge/pnpm-12.21.0-F69220?style=flat-square)](https://pnpm.io)

**Offline-first personal Miro-style whiteboard — no backend, no CDN.**

A single-user whiteboard that runs entirely in the browser. Everything is local, so it makes **zero network requests** at runtime and works from a plain folder.

![Board view](docs/screenshots/board.png)

## Run it

**Just open it** — double-click `mira.html`. Everything works from `file://`.

**Or use the source:**

```powershell
pnpm install
pnpm dev
```

Rebuild the single offline file:

```powershell
pnpm build:mira
```

`mira.html` is the prebuilt single-file version. `dist-offline/index.html` is the build output.

## Where your data lives

- Boards, version history, images → IndexedDB (`miro-clone-db`)
- Active board mirror → `localStorage["miro-clone-board-v1"]`
- Current board / settings → `localStorage`

Everything stays on this device. Clearing site data deletes your boards.

## Features

- [x] Infinite canvas with sticky notes, text, shapes, frames, images, pens and connectors
- [x] Rich text: headings, size, font family, colour, line spacing, lists, alignment and links
- [x] Groups, layers, minimap, templates, comments and version history
- [x] Import/export PNG, JPG, SVG, PDF, PPTX, JSON and encrypted board files
- [x] PDF and native PPTX visual import
- [x] WebGL vector renderer with automatic Canvas2D fallback
- [x] Dark mode, installable PWA and touch gestures

## Honest limits

- Single-user only — no collaboration, sharing or permissions.
- Everything is local; there is no account or cloud sync.
- OCR, QR sharing and cross-user collaboration are intentionally out of scope.
- Very large boards fall back to Canvas2D above roughly 1,000 visible objects.

## Version

Current release: **v1.0.0** — see [releases](https://github.com/nazmuhd/mira/releases).

## License

Licensed under the **GNU Affero General Public License v3.0 or later** (AGPL-3.0-or-later). See [LICENSE](LICENSE) for the full text.

Because this is a web application, the AGPL's network clause applies: if you run a modified version and let other people use it over a network, you must offer them the corresponding source.
