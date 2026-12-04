// Dev only (never imported by the app): a long-run soak test of the real frame loop.
// Simulates a gig through viz.frame(): songs with a beat and an energy arc, gaps between them,
// a world change every song (crossfade), a palette crossfade every few songs, idle auto-switch,
// thumbnails, and a few WebGL context losses + restores. Synthetic audio is injected at the
// analyser, so the play state, Conductor, show control and styles all run for real.
//
// While it runs it counts live WebGL objects (create* minus delete*) by type. Those counts must
// stay flat from the first sample on (and from the first sample after each graphics reset, which
// rebuilds everything): anything that climbs song after song is a leak. JS heap (performance.memory, Chrome) is sampled too; it is noisy without a forced GC,
// so it reports the lowest value seen per sample window.
//
//   const { soak } = await import('/js/dev/soak.js');
//   const r = await soak(viz, { minutes: 60 });   // simulated minutes (runs faster than real time)
//   r.samples → one row per simulated `every` s; r.verdict → { leaks: [...], heapGrowthMB, ... }
//
// Frames are stepped by hand (the Claude pane is usually hidden), dt = 1/30 s by default. The
// governor is paused (stepped frames would look like 30 fps) and restored afterwards.
const KINDS = ['Buffer', 'Texture', 'VertexArray', 'Framebuffer', 'Renderbuffer', 'Program', 'Shader'];

function countGl(gl) {
  const live = Object.fromEntries(KINDS.map((k) => [k, 0]));
  const saved = {};
  for (const k of KINDS) {
    const c = 'create' + k, d = 'delete' + k;
    saved[c] = gl[c]; saved[d] = gl[d];
    const live0 = new WeakSet();
    gl[c] = function (...args) { const o = saved[c].apply(gl, args); if (o) { live[k]++; live0.add(o); } return o; };
    gl[d] = function (o) { if (o && live0.has(o)) { live[k]--; live0.delete(o); } return saved[d].call(gl, o); };
  }
  return { live, restore() { for (const [name, fn] of Object.entries(saved)) gl[name] = fn; } };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function soak(viz, { minutes = 60, dt = 1 / 30, every = 300, songLen = [150, 300], gapLen = [6, 20], losses = 3, paletteEvery = 3, seed = 7, log = true } = {}) {
  const { styles, renderer, analyser, governor, s, store } = viz;
  let rs = seed; const rnd = () => ((rs = (rs * 16807) % 2147483647) / 2147483647);
  const gl = renderer.gl, counter = countGl(gl);
  const saved = { analyse: analyser.update, gov: governor.enabled, auto: s.autoSwitch, override: styles.override };
  governor.enabled = false; s.autoSwitch = true;

  // ---- synthetic gig: alternating songs and gaps
  const total = minutes * 60;
  const plan = []; for (let t = 0; t < total;) { const L = songLen[0] + rnd() * (songLen[1] - songLen[0]); plan.push({ t0: t, t1: t + L, song: true }); t += L; const G = gapLen[0] + rnd() * (gapLen[1] - gapLen[0]); plan.push({ t0: t, t1: t + G, song: false }); t += G; }
  const lossAt = Array.from({ length: losses }, (_, i) => total * (i + 1) / (losses + 1));
  let simT = 0, beatT = 0, idx = 0, songs = 0;
  const d = analyser.data;
  analyser.update = (fdt) => {
    const seg = plan[idx];
    d.beat = false;
    if (seg?.song) {
      const u = (simT - seg.t0) / (seg.t1 - seg.t0);
      // an arc with a breakdown at 55-65 % and a lift after it
      const e = u < 0.1 ? 0.35 : u < 0.55 ? 0.55 + u * 0.3 : u < 0.65 ? 0.3 : u < 0.9 ? 0.85 : 0.4;
      if ((beatT += fdt) >= 0.5) { beatT -= 0.5; d.beat = u < 0.55 || u > 0.65; if (d.beat) { d.beatCount++; d.beatPulse = 1; d.beatStrength = 2; } }
      d.beatPulse *= Math.exp(-fdt / 0.18);
      d.level = Math.min(1, e * 0.8 + d.beatPulse * 0.2); d.bass = Math.min(1, e * 0.6 + d.beatPulse * 0.4);
      d.mid = e * 0.7 + Math.sin(simT * 1.7) * 0.1; d.high = e * 0.6 + Math.sin(simT * 3.1) * 0.15;
      d.energy += (e - d.energy) * Math.min(1, fdt);
      d.rmsDb = -30 + e * 20; d.rmsDbSmooth += (d.rmsDb - d.rmsDbSmooth) * Math.min(1, fdt * 10);
    } else {
      for (const k of ['level', 'bass', 'mid', 'high', 'energy']) d[k] *= Math.exp(-fdt / 0.3);
      d.beatPulse *= Math.exp(-fdt / 0.18);
      d.rmsDb = -100; d.rmsDbSmooth += (-100 - d.rmsDbSmooth) * Math.min(1, fdt * 3);
    }
    return d;
  };

  const samples = [], visited = new Set(), heapWin = [];
  const heap = () => (performance.memory ? performance.memory.usedJSHeapSize / 1048576 : NaN);
  const snap = () => ({ t: Math.round(simT / 60) + ' min', ...counter.live, heapMB: +Math.min(...heapWin).toFixed(1), worlds: visited.size, songs, broken: styles.broken.size, lost: renderer.lost });
  let nextSample = every, nextLoss = 0, frames = 0, nowMs = performance.now();
  const wall0 = performance.now();
  let baseline = null, afterLoss = [];
  try {
    while (simT < total) {
      // segment boundaries: a new song changes world (and sometimes palette)
      while (plan[idx] && simT >= plan[idx].t1) {
        idx++;
        if (plan[idx]?.song) {
          songs++;
          styles.goNext();
          if (songs % paletteEvery === 0) { const all = store.all; styles.applyPalette(rnd() < 0.25 ? null : all[Math.floor(rnd() * all.length)], 2); }
        }
      }
      // context loss + restore (events are async on the OffscreenCanvas)
      if (nextLoss < lossAt.length && simT >= lossAt[nextLoss]) {
        nextLoss++;
        const ext = gl.getExtension('WEBGL_lose_context');
        if (ext) {
          ext.loseContext(); await sleep(50);
          for (let i = 0; i < 10; i++) { nowMs += dt * 1000; viz.frame(nowMs); }
          ext.restoreContext(); await sleep(100);
          afterLoss.push(Math.round(simT / 60));
          baseline = null;   // objects from before the loss are gone without a delete: re-baseline
        }
      }
      nowMs += dt * 1000; simT += dt; frames++;
      viz.frame(nowMs);
      visited.add(styles.cur);
      heapWin.push(heap()); if (heapWin.length > 600) heapWin.shift();
      if (frames % 300 === 0) await sleep(0);   // keep the page alive
      if (simT >= nextSample) {
        nextSample += every;
        const row = snap();
        // the first sample (and the first after each graphics reset) is the baseline; nothing may climb after it
        if (!baseline) baseline = { ...counter.live, at: row.t };
        samples.push(row);
        if (log) console.log('[soak]', JSON.stringify(row));
      }
    }
  } finally {
    analyser.update = saved.analyse; governor.enabled = saved.gov; s.autoSwitch = saved.auto;
    styles.applyPalette(saved.override, 0);
    counter.restore();
  }
  const last = counter.live;
  const leaks = baseline ? KINDS.filter((k) => last[k] > baseline[k]).map((k) => `${k} ${baseline[k]} -> ${last[k]}`) : ['no sample taken (run longer than `every`)'];
  const hs = samples.map((r) => r.heapMB).filter(Number.isFinite);
  const verdict = {
    simMinutes: minutes, wallSeconds: +((performance.now() - wall0) / 1000).toFixed(0), frames, songs, worldsShown: visited.size,
    contextLosses: afterLoss, baselineAt: baseline?.at, leaks, broken: [...styles.broken].map((i) => styles.name(i)),
    heapStartMB: hs[1], heapEndMB: hs[hs.length - 1], heapGrowthMB: hs.length > 2 ? +(hs[hs.length - 1] - hs[1]).toFixed(1) : null,
  };
  return { samples, verdict };
}
