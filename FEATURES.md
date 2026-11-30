# Feature status & frontend roadmap

Frontend-only, offline, single-user. Everything listed as implemented runs locally without a server or account.

## Implemented

### Objects and editing
- Infinite canvas, pan/zoom, viewport culling, cached grid, smart alignment guides and **equal-spacing guides**.
- Sticky notes (colours, sizes, tags, conversion, auto-fit text), text, **27 shapes**, lines/arrows, frames, images, freehand pens, connectors.
- **Frame rotation** with contents baked/rotated around the frame centre.
- **Nested frames** with recursive membership/move/copy/delete and optional **Clip contents to frames**.
- **Rotation** (15° snapping, rotation-aware hit-testing, resize, text editing, connectors, export), including tables/polls/Kanban/cards/mind maps/file/embed objects.
- **Groups/nested groups**, group scope, lock/unlock, hide/show, arrow-key nudge, copy/cut/paste/duplicate, multi-select, marquee, **lasso selection**.
- **Align (6 modes)**, **distribute**, connector labels, curved/straight/orthogonal routing, arrow-end toggles, **draggable connector labels**, **draggable waypoints**.
- **Smart drawing**: freehand strokes snap into straight lines, rectangles or ellipses when enabled.
- Image crop, fit/fill, aspect lock, replace; SVG paste/drop rasterised into embedded images.
- **Editable table widget**: row/column counts, **column widths**, **merged ranges (A1:B2 syntax)**, header bold, striped rows, alignment, in-cell editing.
- **Poll widget**: native question/options, click-to-vote, single-vote reassignment, option editor.
- **Kanban widget**: native columns/cards, add/remove columns and cards, move cards between columns.
- **Card widget**: title, description, checklist with done states.
- **Mind map widget**: central topic, radial branches and **sub-branches**, curved connectors, editor.
- **Local file attachments**: non-image files embedded as data URLs, rendered as file cards and downloadable by double-click.
- **Comments** (local threads, replies, resolve), reactions, sticker objects.
- **Embeds** with optional **locally cached preview images**.
- **Rich text**: Tiptap-based in-place editor with per-range bold, italic, underline, strike-through, font size, font family, colour and line-height; bulleted/numbered lists, H1/H2 headings, alignment and safe inline links. Four toolbar dropdowns show the current style (Body/H1/H2), size (S/M/L/XL), family and line spacing; formatting applies to the whole object when only a cursor is placed. Floating toolbar plus Ctrl/Cmd+B/I/U/K.
- **On-canvas widget editing**: tables, polls, Kanban boards, cards and mind maps are edited directly on the canvas through inline overlays that track pan, zoom and theme; rotated objects fall back to the floating editor.
- **Touch gestures**: two-finger pinch/pan, long-press context menu, touch-sized hit tolerance.
- **Live ink**: pen strokes are drawn on a dedicated overlay and committed on pointer-up, so drawing never re-renders the board per point; coalesced pointer events, distance decimation and pressure widths.
- **Spatial eraser**: candidates come from the spatial index, removals are batched per pointer move, strokes split once, and history commits once per gesture.
- **Adaptive LOD**: above ~1,000 visible objects the vector renderer hands off to Canvas2D, sticky shadows/borders are skipped at low zoom, and text is deferred until readable (2,000-object drag ~5 ms, 5,000-object drag ~7 ms in headless Edge).
- **Async imports**: PPTX archives unzip asynchronously, PDF/PPTX imports yield between pages/slides with progress toasts, and Tiptap is prefetched on first interaction. Autosave runs on an idle callback.
- **Menus and tooltips**: separate app/board menus, hover submenus with viewport flipping, keyboard navigation, and a floating tooltip layer that wraps and never clips long text.
- **Pen pressure**: stylus pressure varies stroke width.

### Navigation, UI and data
- Miro-style top bar, tool rail, contextual format bar, zoom/history bar, menus, tooltips, modals, toasts.
- **Minimap**, **Layers panel**, **board search** and **cross-board search**.
- **Dark mode** with a **top-bar toggle** (per board, system preference on first run), background styles/colours, appearance dialog, **high-contrast interface**, reduced-motion support. Shape labels auto-contrast with their fill; explicit text colours persist across themes.
- **Frame panel**, present mode, frame backgrounds, clipped frame PNG, **frame rotation**.
- **Timer** widget.
- **Multi-board library** in IndexedDB: create/rename/duplicate/delete/star, **folders/collections**, thumbnails, recents and per-board restore.
- **User-defined templates**: save the current board as a template and insert it later from the Templates gallery.
- **Version history**: automatic snapshots (up to 25 per board), manual snapshots and restore.
- **Multi-tab sync + live remote cursors** via BroadcastChannel.
- **File System Access API** where supported.
- Autosave to localStorage plus IndexedDB recovery when localStorage quota is exceeded.
- Import/export: PNG, JPG, transparent PNG, vector SVG, vector PDF, all frames as PDF, **PPTX export (all frames or one board)**, selection/frame PNG, JSON replace/merge, copy board JSON, passphrase-encrypted board files, **HTML rich-text paste**, SVG paste/drop, JSON drag/drop, **PDF page import (rasterised)**, **native PPTX visual import** (slide backgrounds, shapes, text boxes, pictures, tables, charts, SmartArt and lines reconstructed inside one frame per slide, with slide-layout/master placeholder geometry and text styles, multi-stop gradient fills and group transforms) and **legacy .ppt per-slide text import** (original file attached).
- **Export image dialog**: board/selection, PNG/JPG, transparency, 1×/2×/3× scale and 0–96 px padding.
- **WebGL compositor** that draws the background and grid/dots procedurally in a fragment shader (no per-frame background rasterisation) and composites the cached content layer, with automatic 2D fallback.
- **WebGL vector object renderer** (enabled by default when WebGL is available; toggle in the Appearance dialog): PixiJS Graphics/Text/Sprite re-tessellate stickies, shapes, frames, lines, strokes, connectors, images and stickers at the current zoom, including gradient fills, dashed lines/connectors and frame clipping masks; complex widgets and rich text use per-object cached Canvas2D textures. Automatic fallback to the default renderer.
- **OffscreenCanvas content-layer cache** for hover/selection-only repaints, cheap per-object vector signatures, and no full-board autosave on pan/zoom.
- **Web Worker + OffscreenCanvas** image downscaling/WebP encoding.
- **Uniform-grid spatial index** for hit-testing and snapping.
- **Installable PWA** for the multi-file build; single-file offline build.

### Accessibility
- Tab/Shift+Tab object focus cycling, Alt+arrow cycling, Alt+Shift+arrow resizing.
- Canvas focus ring, dynamic object/selection counts, `aria-keyshortcuts`, role/aria labels.
- Screen-reader live announcements and an **interactive object list dialog**.
- Modal focus restoration, focus trapping, high contrast, reduced motion.

---

## Remaining polish (frontend-only)

1. **PPT visual fidelity**: PDF pages are rasterised; PPTX charts and SmartArt are reconstructed as embedded raster images and animations are imported in their static state. Embedded 3-D objects, OLE objects and EMF/WMF media are skipped. Legacy binary `.ppt` layout is not rendered (per-slide text is imported and the original file attached).

### Explicitly out of scope
- OCR, QR-code sharing and cross-user collaboration/share links/accounts were excluded by request.

---

## Known limitations
- Miro's proprietary font/icons are approximated with Inter/Lucide.
- Frame rotation bakes the contents at rotation time; later direct edits inside a rotated frame use the baked orientation.
- PDF import rasterises pages. PPTX charts and SmartArt become embedded images; animations are imported at their static state; EMF/WMF media and 3-D/OLE objects are skipped. Legacy `.ppt` per-slide text is imported and the original file attached.
- The WebGL vector renderer keeps dashed lines and connectors vector; dashed shapes use a cached texture. Frame clipping uses a mask for each object's immediate frame; deeply nested frames clip to the innermost frame.
- SVG/PDF are vector for shapes/text; dashed strokes may render solid in SVG/PDF.
- Comments/reactions are local; multi-tab sync is same-browser only.
- Board library needs IndexedDB; blocked browsers fall back to one localStorage board.

