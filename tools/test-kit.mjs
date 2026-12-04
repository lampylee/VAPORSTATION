// Node test for small kit helpers: K.BeatGate (js/kit/swell.js).
// Usage: node tools/test-kit.mjs   (exit code 1 on failure)
import { BeatGate } from '../js/kit/swell.js';

let fails = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`);
  if (!ok) fails++;
};

// 16 bars of 120 bpm, no tap tempo (BarClock falls back to every 4th beatCount)
function run(beatMotion, k = 1) {
  const g = new BeatGate(), dt = 1 / 60, a = { beat: false, beatCount: 0, beatMotion };
  const out = { fire: 0, fromBar: 0, beatSum: 0, barSum: 0, gaps: [] };
  let last = -1;
  for (let i = 0; i < 64 * 30; i++) {
    a.beat = i % 30 === 0; if (a.beat) a.beatCount++;
    g.update(a, k, dt);
    if (g.fire) { out.fire++; if (g.isBar) out.fromBar++; if (last >= 0) out.gaps.push(i - last); last = i; }
    out.beatSum += g.beat; out.barSum += g.bar;
  }
  return out;
}

const punchy = run(1), medium = run(0.5), gentle = run(0), off = run(1, 0);
check('Punchy fires on every beat', punchy.fire === 64 && punchy.fromBar === 0, `fire ${punchy.fire}`);
check('Punchy has no bar kick', punchy.barSum === 0);
check('Medium fires on every other beat, evenly', medium.fire === 32 && medium.gaps.every((g) => g === 60), `fire ${medium.fire}`);
check('Gentle fires once per bar, from the bar clock', gentle.fire >= 15 && gentle.fire <= 16 && gentle.fromBar === gentle.fire, `fire ${gentle.fire}`);
check('Gentle .beat is always 0', gentle.beatSum === 0);
check('Gentle .bar is 1 on bar frames', gentle.barSum === gentle.fire);
check('Medium .beat / .bar are half strength', medium.beatSum === 32 && Math.abs(medium.barSum - 0.5 * gentle.fire) < 1e-9, `beat ${medium.beatSum} bar ${medium.barSum}`);
check('nothing fires at k = 0', off.fire === 0 && off.beatSum === 0 && off.barSum === 0);
const quarter = run(0.25);
check('beatMotion 0.25: a quarter of beats plus the bars, never two in one frame', quarter.fire > 16 && quarter.fire <= 32, `fire ${quarter.fire}`);

// ---- K.Terrain: a grid that walked to a spot (reusing heights) equals one built fresh there
{
  const { Terrain } = await import('../js/kit/terrain.js');
  const { fbm } = await import('../js/kit/noise.js');
  const r = { createMesh: () => ({ update() {}, dispose() {} }) };
  const height = (x, z) => fbm(x * 0.03, z * 0.03, { octaves: 3, seed: 5 }) * 9 - x * 0.01;
  const walker = new Terrain(r, { size: 120, cells: 30, height });
  let ok = true, x = 0, z = 0, calls = 0;
  const counted = (x2, z2) => { calls++; return height(x2, z2); };
  const w2 = new Terrain(r, { size: 120, cells: 30, height: counted }); calls = 0;
  for (let i = 0; i < 600 && ok; i++) {
    x += Math.sin(i * 0.013) * 1.7 + 0.4; z -= Math.cos(i * 0.007) * 2.1 + (i % 200 === 0 ? 300 : 0);
    walker.follow(x, z); w2.follow(x, z);
    if (i % 50 === 0) {
      const fresh = new Terrain(r, { size: 120, cells: 30, height });
      fresh.lo = walker.lo; fresh.hi = walker.hi; fresh.cx = NaN; fresh.H = null; fresh.follow(x, z);
      for (const k of ['positions', 'normals', 'uvs', 'colors']) if (!walker.geo[k].every((v, j) => v === fresh.geo[k][j])) ok = false;
    }
  }
  check('Terrain: walking (reused heights) equals a fresh build at the same spot', ok);
  const crossings = 600;   // upper bound; each crossing should cost ~one row / column, not the whole grid
  check('Terrain: a cell crossing samples about one edge, not the grid', calls < crossings * 31 * 2 + 3 * 31 * 31, `height calls ${calls}`);
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
