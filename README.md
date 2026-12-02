# Tessella Showcase

**Tessella — the generative studio in your browser.** Four tracks of generative and composed music, synthesised live
in WebAssembly, right in the page.

**▶ Open it: <https://stephenwil.github.io/tessella-showcase/>**

| Page | What it is |
| --- | --- |
| [Showcase](https://stephenwil.github.io/tessella-showcase/showcase/) | The tunes: play any of them live, download its `.tsp`, open a share link, or **Remix** it in the Studio. Each tune's cover and banner are drawn from its own music. |
| [Studio](https://stephenwil.github.io/tessella-showcase/sim/) | The instrument: a 4-track generative synthesizer with an oscilloscope, WAV and 4-track stem recording, Web MIDI, share links and beginner lessons. |
| [Sound Editor](https://stephenwil.github.io/tessella-showcase/editor/) | A big-screen editor for the song playing in an open Studio tab. |
| [Manual](https://stephenwil.github.io/tessella-showcase/manual/) | The user and technical manual. |

## Share a tune

Make a song in the Studio and press **🔗 Share link**: the whole song travels inside the link (about 2 KB), nothing is
uploaded. Anyone who opens it hears your song and can change it.

## Source and licences

- **The sound engine** (`sim/melodee.wasm`) and **the Studio and Sound Editor pages** are free software under the
  **GNU General Public License, version 3 only** (`LICENSE`). The engine is a modified version of
  [Tessera](https://github.com/Rastapopolix/tessera) (Theo Dainis), [Melodee](https://github.com/keremimo/melodee)
  (Kerem Kilic, Ellic Studio) and [Felucca](https://github.com/hugelton/Felucca) (Leo Kuroshita, Hügelton
  Instruments). Its complete source is in [`source/`](source/): rebuild it byte for byte from that zip alone
  (`source/README.md` says how). The pages are their own source. Bundled fonts and ports keep their own licences
  (listed in the zip's `LICENSING.md`).
- **Tessella's own work** here is **MIT** (`LICENSE-MIT.txt`, Copyright (c) 2026 Stephen Wilson): the Showcase page,
  share links (`sim/share.js`), the original tunes IRON COMET, SOFT LANTERN and AFTERGLOW SIGNAL, and every tune's
  cover and banner (`showcase/thumbs/`).
- **The eight classic tunes** (Still Tide, Koto Garden, Low Harbour, Slow Light, Cedar Rain, Undertow, Paper Kites,
  Ember Field) come with Tessera, under its licence (GPL-3.0-only).
