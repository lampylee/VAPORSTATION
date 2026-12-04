# Vaporstation — agent notes

Live audio-reactive visualizer with an authentic PS1 look, used fullscreen at gigs.
Plan: `ROADMAP.md`. **Current status, open items and next steps: `docs/HANDOFF.md`.** User-facing docs: `README.md`, printable operator sheet `docs/cheat-sheet.html` (keep it in step with README keys). **Building an environment? Read `docs/ENVIRONMENT-GUIDE.md` and copy `js/styles/kit-demo.js`.**

## Hard rules
- Static web app: plain ES modules + WebGL2, **no build step, no runtime dependencies**. Must work fully offline.
- 60 fps on a mid-range laptop. Budget per environment: ≤150 draw calls, ≤20k triangles at 320×240.
- **Nothing ever hard-cuts.** Every reaction is multiplied by `intensity` (0 = calm idle ambient, never black/frozen). Style and palette changes crossfade.
- Everything renders through the shared pipeline in `js/gfx/ps1.js`. Don't add per-style post effects; extend the pipeline instead.
- No modern effects: no bloom, soft shadows, smooth gradients (dither only), mipmaps or AA.
- Environments may evoke the *mood* of late-90s games, but use original names, layouts and art. Never recreate a specific game's characters, logos, maps or assets.

## Run / verify
- `node serve.js` → http://localhost:8080 (creates `demo/demo.wav` on first run).
- **Play demo track** button: synthetic gig with silence, a 1.2 s mid-song stop, a quiet passage, and a gap between songs. Press **D** for the debug overlay (state, intensity, beats, fps).
- `test.html`: bare pipeline test scene.
- `?kiosk` (what `kiosk.bat` opens): no panel / cursor, live input on. `sw.js` caches the app for offline use (network first, so edits still show; `?nosw` skips it). `?selftest`: pre-show check (short bench of every style + GPU / audio / MIDI / offline / power report; rewrites the heavy list).
- Projector: **W** (or the Show card button) opens `output.html`, a second window with only the picture; the laptop then shows the operator view. `kiosk.bat dual` (`?kiosk&dual`) opens it by itself (pop-ups allowed, window management pre-granted). Click the projector window once for fullscreen.
- Node tests: `node tools/test-output.mjs` (frame guard, health, screen pick), `tools/test-manager.mjs`, `tools/test-conductor.mjs`, `tools/test-shape.mjs` (song shape, groove, beatMotion), `tools/test-safety.mjs` (governor, watchdog), `tools/test-kit.mjs` (`K.BeatGate`, terrain), `tools/test-audio.mjs` (analyser + play state: silence, auto-gain, beats, clipping, NaN, dropped input, a short gig).
- `http://localhost:8080/?bench`: cycles every style idle → active with synthetic audio, logs fps / CPU ms / draws / tris via `console.table` and `window.benchResults`. Real fps needs a visible window: the Chrome DevTools MCP opens one (on this laptop it runs on the integrated AMD GPU, a good gig-laptop stand-in; add `cpuThrottlingRate: 4` for a slow CPU). Wait for the result from inside the page, never with a DOM-polling wait (it eats the frame budget when throttled).
- Soak test (`js/dev/soak.js`, dev only): `(await import('/js/dev/soak.js')).soak(viz, { minutes: 180 })` runs a simulated gig through the real frame loop (~40× real time) and reports live WebGL objects by type, JS heap, broken styles. Counts must stay flat between graphics resets.
- The Claude browser pane blocks microphone access; test live input in real Chrome.

## Architecture
- `js/audio/` — engine (devices, file mode), analyser (bands, beat, auto-gain), playstate (hysteresis + intensity).
- `js/gfx/ps1.js` — low-res FBOs, vertex snap, affine UVs, per-vertex fog/light, CLUT palette lookup, dissolve + dither composite, nearest upscale, CRT.
- `js/gfx/textures.js` — procedural **indexed** textures (palette slot per pixel).
- `js/palette/` — palette model (4 ramps × 4 shades + roles), live crossfading palettes, library, user store, editor UI.
- `js/kit/` — world kit: sky, terrain, particles, sprites, props, camera rigs, swell helpers, `moods.js` (`K.Moods`: section-crossfaded named states), GLB loader, fantasy lights (fire, candles, lightning). The pipeline has up to 4 per-vertex point lights (`r.setPointLights`).
- `js/show/` — show control between audio and styles (hold, freeze, blackout, big-moment flash, strobe-safe beat limiter, tap tempo → `audio.bpm/beatPhase/bar`), the Conductor (`conductor.js`: intensity follows the song's shape, `audio.section/build/drop/songTime`, auto tempo; `node tools/test-conductor.mjs`), `shape.js` (song shape: section → eased `audio.shape` close / pace / fog / weather / phrase; `groove` and `beatMotion` come from the Feel `PROFILES` in `control.js`; at Gentle nothing moves per beat), Web MIDI with learn, panel UI incl. environment browser thumbnails. Projector output: the renderer draws into an OffscreenCanvas and each frame goes to the current sink (`output.js`: laptop `#view` or the projector window, falls back to the laptop when it's lost); `output-logic.js` (frame guard: either window's rAF drives, health line, screen pick); `operator.js` (operator view); `output-page.js` (the projector page).
- `js/setlist/` — setlists (song → palette + environment pool), cue-until-silence stepping, panel + editor.
- `js/safety/` — gig safety: performance governor (steps detail down, marks heavy styles) and watchdog (WebGL context loss/restore, audio resume + input reopen). The style manager skips any style that throws.
- `js/styles/` — one file per environment + `index.js` registry + `manager.js` (crossfades, idle auto-switch, palettes).

## Palettes (CLUT)
A palette is 16 colours = 4 ramps × 4 shades (dark → light). Index = `ramp * 4 + shade` (`R(ramp, shade)`).
- ramp 0 **base** (main surfaces), 1 **secondary**, 2 **accent** (glows, flashes), 3 **atmosphere** (fog/sky, dark → light).
- Roles point at indices: `fog`, `ambient`, `light`, `glow`, `flash`.
- Textures store indices, so any palette recolours any environment. Index 255 = transparent.
- Styles read colours with `this.pal.color(R(r, s))` / `this.pal.role('fog')`. Never hard-code RGB in a style.

## Style contract
```js
export class MyStyle {
  static meta = { name: 'My Style' };
  static palette = fromKeys('mystyle', 'My Style', [base, secondary, accent, atmosphere]);
  init(r) {}                          // meshes + indexed textures; this.pal is already set
  update(audio, intensity, dt) {}     // audio: level bass mid high (0..1), beat, beatPulse, beatCount
  render(r) {}                        // clear, camera, fog, light, draw
  dispose(r) {}
  enter() {}                          // optional: coming on screen; own K.Moods / rigs are snapped by the manager first
}
```
Register it in `js/styles/index.js`. Verify idle (intensity 0) and full intensity in the browser, plus `?bench`.
