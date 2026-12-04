// Node test for the gig-safety layer: js/safety/governor.js and js/safety/watchdog.js.
// Usage: node tools/test-safety.mjs   (exit code 1 on failure)
// Browser globals (document, localStorage, location, timers) are stubbed; time is stepped by hand.

let fails = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`);
  if (!ok) fails++;
};

// ---------------- browser stubs ----------------
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.sessionStorage = { setItem() {}, getItem() { return null; } };
let reloads = 0;
globalThis.location = { reload() { reloads++; } };
const el = () => ({ style: {}, id: '' });
globalThis.document = { hidden: false, createElement: el, body: { appendChild() {} } };
let now = 0;
globalThis.performance = { now: () => now };
// manual timers
let timers = [];
globalThis.setTimeout = (fn, ms) => { const t = { fn, at: now + ms, id: timers.length + 1 }; timers.push(t); return t.id; };
globalThis.clearTimeout = (id) => { timers = timers.filter((t) => t.id !== id); };
const advance = (ms) => { now += ms; const due = timers.filter((t) => t.at <= now); timers = timers.filter((t) => t.at > now); due.forEach((t) => t.fn()); };
const quiet = { info: console.info, warn: console.warn, error: console.error };
console.info = console.warn = console.error = () => {};

const { Governor } = await import('../js/safety/governor.js');
const { Watchdog } = await import('../js/safety/watchdog.js');

// ---------------- Governor ----------------
const mkStyles = (n = 8) => {
  const classes = Array.from({ length: n }, (_, i) => ({ meta: { name: 's' + i, hidden: i === 0 } }));
  const m = {
    classes, cur: 1, avoid: new Set(), transitioning: false, nexts: 0,
    name: (i) => classes[i].meta.name,
    get rotation() { return classes.map((_, i) => i).filter((i) => i > 0 && !m.avoid.has(i)); },
    goNext() { m.nexts++; },
  };
  return m;
};
const mkRenderer = (dpr = 2) => ({ quality: 1, params: { maxDpr: 0 }, out: { dpr }, resizes: 0, resize() { this.resizes++; } });
const keyOf = (C) => C.meta.name;
// feed `secs` seconds of frames at `fps`
const feed = (g, fps, secs) => { const ms = 1000 / fps; for (let t = 0; t < secs * 1000; t += ms) { now += ms; g.update(ms, ms / 1000); } };

{
  store.clear();
  const r = mkRenderer(2), s = mkStyles(16), g = new Governor(r, s, keyOf);
  feed(g, 60, 20);
  check('governor: 60 fps never steps down', g.tier === 0 && r.quality === 1 && !r.params.maxDpr);
  feed(g, 40, 4.5);   // warm-up already over: the first slow window
  check('governor: slow window, dpr > 1 -> tier 1 caps the backbuffer', g.tier === 1 && r.params.maxDpr === 1 && r.resizes === 1, `tier ${g.tier}`);
  feed(g, 40, 5);
  check('governor: next slow window -> tier 2 particles to 60%', g.tier === 2 && g.quality === 0.6, `tier ${g.tier} q ${g.quality}`);
  check('governor: particle quality ramps, never pops', r.quality < 1 && r.quality > 0.6 || r.quality === 0.6, `q ${r.quality}`);
  feed(g, 40, 5);
  check('governor: then the showing style is marked heavy', g.heavy.has('s1') && s.avoid.has(1), [...g.heavy].join());
  check('governor: heavy list persists', JSON.parse(store.get('vaporstation.heavy')).includes('s1'));
  check('governor: 40 fps (not awful) does not force a switch', s.nexts === 0);
  // a style switch is a crossfade, which restarts the measuring window
  const switchTo = (c) => { s.cur = c; s.transitioning = true; g.update(16, 0.016); s.transitioning = false; };
  switchTo(2); feed(g, 20, 5);
  check('governor: under 30 fps leaves the style at once', g.heavy.has('s2') && s.nexts === 1, `nexts ${s.nexts}`);
  switchTo(3); feed(g, 20, 5);
  check('governor: a second forced switch within a minute is not taken', g.heavy.has('s3') && s.nexts === 1, `nexts ${s.nexts}`);
  // a fresh governor reads the heavy list back
  const g2 = new Governor(mkRenderer(), mkStyles(), keyOf);
  check('governor: reload restores the heavy list into avoid', g2.heavy.has('s1') && g2.styles.avoid.has(1));
  g.reset();
  check('governor: reset clears heavy, tier, dpr and quality', g.tier === 0 && g.heavy.size === 0 && !r.params.maxDpr && r.quality === 1 && s.avoid.size === 0);
}
{
  store.clear();
  const r = mkRenderer(1), s = mkStyles(), g = new Governor(r, s, keyOf);
  feed(g, 40, 9);
  check('governor: at dpr 1, the first step is particles (no useless resize)', g.tier === 2 && r.resizes === 0, `tier ${g.tier}`);
}
{
  store.clear();
  const r = mkRenderer(1), s = mkStyles(), g = new Governor(r, s, keyOf);
  feed(g, 20, 4);
  check('governor: the warm-up after start is ignored', g.tier === 0, `tier ${g.tier}`);
  s.transitioning = true; feed(g, 20, 10);
  check('governor: crossfades (two styles drawing) are not measured', g.tier === 0, `tier ${g.tier}`);
  s.transitioning = false; document.hidden = true; feed(g, 20, 10); document.hidden = false;
  check('governor: a hidden window is not measured', g.tier === 0);
  for (let i = 0; i < 20; i++) { now += 800; g.update(800, 0.8); }
  check('governor: hitches over 500 ms (sleep, debugger) are ignored', g.tier === 0);
  g.enabled = false; feed(g, 20, 10);
  check('governor: disabled does nothing', g.tier === 0);
}
{
  // saturation: 8 styles, 7 visible -> stops marking after max(2, floor(7/4)) = 2
  store.clear();
  const r = mkRenderer(1), s = mkStyles(8), g = new Governor(r, s, keyOf);
  feed(g, 40, 15);   // warm-up, particles, first heavy
  for (const c of [2, 3, 4, 5]) { s.cur = c; feed(g, 40, 4); }
  check('governor: stops marking when many styles are slow (machine, not style)', g.heavy.size === 2 && g.saturated, `heavy ${g.heavy.size}`);
}

// ---------------- Watchdog ----------------
const mkCanvas = () => { const h = {}; return { h, addEventListener: (n, f) => { h[n] = f; } }; };
const mkWatchdog = (o = {}) => {
  const canvas = mkCanvas();
  const engine = { mode: 'live', running: true, ctx: { state: 'running', resumes: 0, resume() { this.resumes++; return Promise.resolve(); } }, analyser: null };
  const calls = { reopen: 0, rebuild: 0, restore: 0, cover: [] };
  const w = new Watchdog({
    canvas, engine, renderer: { lost: false, fogColor: [0.2, 0.3, 0.4], restore() { calls.restore++; this.lost = false; } },
    styles: { rebuild() { calls.rebuild++; if (o.rebuildThrows) throw new Error('boom'); } },
    governor: { settles: 0, settle() { this.settles++; } },
    wantLive: () => o.want ?? true,
    reopenLive: async () => { calls.reopen++; if (o.reopenOk) engine.mode = 'live'; },
    onCover: (on) => calls.cover.push(on),
    ...o.extra,
  });
  return { w, canvas, engine, calls };
};
const tick = async (w, secs, dt = 0.1) => { for (let t = 0; t < secs - 1e-9; t += dt) { w.update(dt); await null; await null; } };

{
  const { w, engine, calls } = mkWatchdog();
  engine.mode = 'none';
  check('watchdog: input wanted but closed counts as gone', w.inputGone);
  await tick(w, 0.6);
  check('watchdog: first reopen after 0.5 s', calls.reopen === 1, `reopens ${calls.reopen}`);
  await tick(w, 0.9);
  check('watchdog: backoff doubles to 1 s', calls.reopen === 1, `reopens ${calls.reopen}`);
  await tick(w, 0.2);
  check('watchdog: second reopen after 1 s', calls.reopen === 2, `reopens ${calls.reopen}`);
  await tick(w, 60);
  check('watchdog: backoff caps at 10 s', w.backoff === 10 && calls.reopen >= 6 && calls.reopen <= 10, `backoff ${w.backoff} reopens ${calls.reopen}`);
  engine.mode = 'live'; await tick(w, 0.2);
  check('watchdog: back live resets the backoff and is not gone', w.backoff === 0.5 && !w.inputGone);
}
{
  const { w, engine, calls } = mkWatchdog({ reopenOk: true });
  engine.mode = 'none';
  await tick(w, 0.6);
  check('watchdog: a successful reopen keeps backoff at 0.5', calls.reopen === 1 && engine.mode === 'live' && w.backoff === 0.5);
}
{
  const { w, engine, calls } = mkWatchdog({ want: false });
  engine.mode = 'none';
  await tick(w, 5);
  check('watchdog: no reopen when live input is not wanted', calls.reopen === 0 && !w.inputGone);
}
{
  // dead stream: exact zeros for 8 s -> reopen; a noise floor is fine
  const { w, engine, calls } = mkWatchdog();
  let level = 0;
  engine.analyser = { fftSize: 32, getFloatTimeDomainData(b) { b.fill(0); b[3] = level; } };
  level = 1e-5; await tick(w, 20);
  check('watchdog: a quiet noise floor is not a dead stream', calls.reopen === 0 && !w.inputGone);
  level = 0; await tick(w, 7.4);
  check('watchdog: under 8 s of exact zeros does nothing', calls.reopen === 0);
  await tick(w, 1);
  check('watchdog: 8 s of exact zeros reopens the input and shows it as gone', calls.reopen === 1 && w.deadStream && w.inputGone);
  level = 1e-5; await tick(w, 0.6);
  check('watchdog: the first real sample clears the dead-stream flag', !w.deadStream && !w.inputGone);
}
{
  const { w, engine } = mkWatchdog();
  engine.ctx.state = 'suspended';
  await tick(w, 4.05);
  check('watchdog: a suspended AudioContext is resumed at once, then every 2 s', engine.ctx.resumes === 3, `resumes ${engine.ctx.resumes}`);
  engine.mode = 'none'; const before = engine.ctx.resumes; await tick(w, 4);
  check('watchdog: no resume attempts with no audio mode', engine.ctx.resumes === before);
}
{
  // WebGL context lost -> cover -> restored -> rebuild -> cover fades
  reloads = 0;
  const { w, canvas, calls } = mkWatchdog();
  let prevented = false;
  canvas.h.webglcontextlost({ preventDefault: () => { prevented = true; } });
  check('watchdog: context loss asks for a restore and covers the picture', prevented && w.renderer.lost && calls.cover.join() === 'true');
  advance(800);
  canvas.h.webglcontextrestored();
  check('watchdog: restore rebuilds renderer and styles, settles the governor', calls.restore === 1 && calls.rebuild === 1 && w.governor.settles === 1);
  advance(200);
  check('watchdog: the cover fades after the rebuild', calls.cover.join() === 'true,false');
  advance(10000);
  check('watchdog: no reload after a good restore', reloads === 0);
}
{
  reloads = 0;
  const { canvas } = mkWatchdog();
  canvas.h.webglcontextlost({ preventDefault() {} });
  advance(5900);
  check('watchdog: still waiting before 6 s', reloads === 0);
  advance(200);
  check('watchdog: no restore in 6 s reloads the page', reloads === 1);
}
{
  reloads = 0;
  const { canvas } = mkWatchdog({ rebuildThrows: true });
  canvas.h.webglcontextlost({ preventDefault() {} });
  canvas.h.webglcontextrestored();
  check('watchdog: a rebuild that throws reloads the page', reloads === 1);
}

Object.assign(console, quiet);
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
