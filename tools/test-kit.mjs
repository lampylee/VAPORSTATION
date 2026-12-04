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

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
