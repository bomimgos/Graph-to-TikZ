# Graph to TikZ — source

The editor's source code: plain JavaScript modules, no build step, no dependencies.

## Running it

Browsers won't load JavaScript modules from a file opened by double-clicking, so
serve this folder with any local web server and open the page it prints, e.g.

    python3 -m http.server 8000      # then open http://localhost:8000

(If you just want to USE the editor, `graph-to-tikz.html` is the same editor
bundled into one file that opens directly, no server needed.)

## Rebuilding the single-file version after editing

    npm install esbuild
    npx esbuild src/main.js --bundle --format=iife --outfile=app.js

then paste `style.css` into a `<style>` tag and `app.js` into a `<script>` tag at
the end of `<body>` of a copy of `index.html` (replacing the `<link>` and the
module `<script>`).

## Where things are

- `src/main.js`: wires everything together; toolbar order
- `src/theme.js`: every color, size and default (TikZ scale, palette, arrowheads...)
- `src/tikz.js`: the TikZ export
- `src/model.js`: the graph data; `src/render.js`: drawing
- `src/tools/`: Lasso, Node, Line, Trim, Laser, Highlighter, Eraser, Paint bucket
- `src/faces.js`: face detection for the paint bucket
- `src/layout.js`: Beautify
- `src/importer.js`, `src/imageread.js`, `src/glyphs.js`: the screenshot importer
