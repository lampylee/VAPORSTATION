// Node test for the audio front end: Analyser (js/audio/analyser.js) and PlayState
// (js/audio/playstate.js), fed by a fake AnalyserNode with synthetic signals: silence,
// steady music, quiet vs loud songs, kicks, clipping, NaN / +Inf from a bad driver, a dropped
// input, and a gig timeline (sparse intro, 1.2 s stop, quiet passage, gap between songs).
// Usage: node tools/test-audio.mjs   (exit code 1 on failure)
import { Analyser } from '../js/audio/analyser.js';
import { PlayState } from '../js/audio/playstate.js';
import { DEFAULTS } from '../js/settings.js';

let fails = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`);
  if (!ok) fails++;
};
const fmt = (v) => (typeof v === 'number' ? +v.toFixed(3) : v);

const DT = 1 / 60, S = { ...DEFAULTS };
const SILENT = -Infinity;   // what a real AnalyserNode reports for an empty bin

/**
 * A fake AnalyserNode. `sig` is set before each frame:
 *   amp    time-domain sine amplitude (RMS = amp / √2); NaN to simulate a bad buffer
 *   bass / mid / high   dB for every bin in that range (-Infinity = silent)
 *   kick   extra dB added to 30..150 Hz on this frame
 *   inf    put +Infinity in one bass bin
 */
function fakeNode() {
  const node = {
    fftSize: 2048, frequencyBinCount: 1024, context: { sampleRate: 48000 },
    sig: { amp: 0, bass: SILENT, mid: SILENT, high: SILENT, kick: 0, inf: false },
    getFloatTimeDomainData(buf) { const a = node.sig.amp; for (let i = 0; i < buf.length; i++) buf[i] = a * Math.sin(i * 0.37); },
    getFloatFrequencyData(buf) {
      const g = node.sig, hz = 48000 / 2048;
      for (let i = 0; i < buf.length; i++) {
        const f = i * hz;
        buf[i] = f < 150 ? g.bass + g.kick : f < 2000 ? g.mid : g.high;
      }
      if (g.inf) buf[3] = Infinity;
    },
  };
  return node;
}

/** Music at `db` dBFS: bands follow the level so auto-gain has something real to track. */
const music = (db, kick = 0) => ({ amp: Math.SQRT2 * 10 ** (db / 20), bass: db - 10, mid: db - 25, high: db - 40, kick, inf: false });
const silence = () => ({ amp: 0, bass: SILENT, mid: SILENT, high: SILENT, kick: 0, inf: false });

/** Runs `seconds` of frames; sigAt(t) returns the signal. Returns per-frame records. */
function run(an, node, seconds, sigAt, { active = true, ps = null, t0 = 0 } = {}) {
  const rec = [];
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    const t = t0 + i * DT;
    node.sig = sigAt(t);
    const d = an.update(DT, S, active);
    if (ps) ps.update(d.rmsDbSmooth, DT, S);
    rec.push({ t, level: d.level, bass: d.bass, mid: d.mid, high: d.high, energy: d.energy, beat: d.beat, rmsDb: d.rmsDb, playing: ps?.playing, k: ps?.intensity });
  }
  return rec;
}
const fresh = () => { const an = new Analyser(), node = fakeNode(); an.attach(node); return { an, node }; };
const last = (rec) => rec[rec.length - 1];
const allFinite01 = (rec) => rec.every((r) => ['level', 'bass', 'mid', 'high', 'energy'].every((k) => Number.isFinite(r[k]) && r[k] >= 0 && r[k] <= 1));
const beats = (rec, from = 0, to = Infinity) => rec.filter((r) => r.beat && r.t >= from && r.t < to).length;
const kickAt = (t, bpm = 120) => ((t * bpm / 60) % 1) < 0.06 ? 12 : 0;   // a ~30 ms kick on every beat

// ---------------------------------------------------------------- Analyser
{
  const { an, node } = fresh();
  const rec = run(an, node, 10, silence);
  check('silence: every value stays 0, no beats', rec.every((r) => r.level === 0 && r.bass === 0 && r.energy === 0 && !r.beat), `level ${fmt(last(rec).level)}`);
  check('silence: rmsDb reads as silence', last(rec).rmsDb <= -100, `rmsDb ${last(rec).rmsDb}`);
}
{
  const { an, node } = fresh();
  const rec = run(an, node, 60, () => music(-20));
  const l = last(rec);
  check('steady music: auto-gain settles level / bands near 0.5', [l.level, l.bass, l.mid, l.high].every((v) => v > 0.35 && v < 0.65), `level ${fmt(l.level)} bass ${fmt(l.bass)} mid ${fmt(l.mid)} high ${fmt(l.high)}`);
  check('steady music: values stay in 0..1 and finite', allFinite01(rec));
}
{
  const quiet = fresh(), loud = fresh();
  const rq = last(run(quiet.an, quiet.node, 60, () => music(-38)));
  const rl = last(run(loud.an, loud.node, 60, () => music(-14)));
  check('quiet and loud songs (24 dB apart) both read about the same after auto-gain', Math.abs(rq.level - rl.level) < 0.1 && rq.level > 0.35, `quiet ${fmt(rq.level)} loud ${fmt(rl.level)}`);
}
{
  const { an, node } = fresh();
  run(an, node, 20, () => music(-20));
  const ref0 = { ...an.ref };
  const rec = run(an, node, 30, silence, { t0: 20 });
  check('silence after music: auto-gain does not adapt (no "normalising up")', Object.keys(ref0).every((k) => an.ref[k] === ref0[k]));
  check('silence after music: values decay to ~0 within 3 s', rec.filter((r) => r.t > 23).every((r) => r.level < 0.01 && r.bass < 0.01), `level@3s ${fmt(rec[180].level)}`);
  check('silence after music: no beats', beats(rec) === 0);
}
{
  const { an, node } = fresh();
  const rec = run(an, node, 30, (t) => music(-20, kickAt(t)));
  const n = beats(rec, 10, 30);
  check('120 bpm kicks: about one beat per kick', n >= 36 && n <= 41, `beats in 20 s: ${n} (40 kicks)`);
  const steady = fresh();
  const rs = run(steady.an, steady.node, 30, () => music(-20));
  check('steady music without kicks: no beats', beats(rs, 5) === 0, `beats ${beats(rs, 5)}`);
}
{
  const { an, node } = fresh();
  const rec = run(an, node, 20, (t) => music(-20, ((t * 12) % 1) < 0.25 ? 12 : 0));   // 12 hits / s
  const ts = rec.filter((r) => r.beat).map((r) => r.t);
  const minGap = Math.min(...ts.slice(1).map((t, i) => t - ts[i]));
  check('fast hits: the cooldown keeps beats at least beatCooldown apart', minGap >= S.beatCooldown - 1e-9, `min gap ${fmt(minGap)} s, ${ts.length} beats`);
}
{
  const { an, node } = fresh();
  const rec = run(an, node, 15, (t) => (t < 10 ? music(-20) : { amp: 4, bass: 20, mid: 10, high: 5, kick: 20, inf: false }));
  check('clipping (amp 4, +20 dB bins): values stay finite and in 0..1', allFinite01(rec), `level ${fmt(last(rec).level)}`);
}
{
  const { an, node } = fresh();
  run(an, node, 10, () => music(-20));
  const rec = run(an, node, 10, (t) => (t < 10.5 ? { ...music(-20), amp: NaN } : t < 11 ? { ...music(-20), inf: true } : music(-20)), { t0: 10 });
  check('NaN buffer then +Inf bin: nothing is poisoned', allFinite01(rec) && Number.isFinite(an.ref.level) && Number.isFinite(an.kickAvg), `level ${fmt(last(rec).level)}`);
  check('NaN buffer then +Inf bin: levels recover', last(rec).level > 0.35, `level ${fmt(last(rec).level)}`);
}
{
  const { an, node } = fresh();
  run(an, node, 10, () => music(-20));
  const rec = run(an, node, 5, () => music(-20), { active: false, t0: 10 });
  check('dropped input (inactive): decays to 0, rmsDb -100', last(rec).level < 0.01 && last(rec).rmsDb === -100 && allFinite01(rec), `level ${fmt(last(rec).level)}`);
  const back = run(an, node, 5, () => music(-20), { t0: 15 });
  check('input back: levels come back', last(back).level > 0.35, `level ${fmt(last(back).level)}`);
}
{
  const { an, node } = fresh();
  const rec = run(an, node, 140, (t) => music(t < 90 ? -22 : -14));
  const verse = rec.find((r) => Math.abs(r.t - 89) < DT / 2).energy, chorus = Math.max(...rec.filter((r) => r.t > 90).map((r) => r.energy));
  check('energy: a louder chorus reads higher than the verse (not normalised away)', chorus > verse + 0.2, `verse ${fmt(verse)} chorus ${fmt(chorus)}`);
  check('energy: stays in 0..1', rec.every((r) => r.energy >= 0 && r.energy <= 1));
}
{
  const { an, node } = fresh();
  const rec = run(an, node, 20, (t) => (t < 10 ? music(-45) : music(-6)));
  const jump = Math.max(...rec.slice(1).map((r, i) => Math.abs(r.level - rec[i].level)));
  check('sudden loud hit after a quiet passage: level clamps at 1 and eases (no single-frame jump to 1)', allFinite01(rec) && jump < 0.5, `max step ${fmt(jump)}`);
}

// ---------------------------------------------------------------- PlayState
const psRun = (seconds, dbAt, ps = new PlayState(), t0 = 0) => {
  const rec = [];
  for (let i = 0; i < Math.round(seconds / DT); i++) { const t = t0 + i * DT; ps.update(dbAt(t), DT, S); rec.push({ t, playing: ps.playing, k: ps.intensity, ramp: ps.ramp }); }
  return { ps, rec };
};
const maxStep = (rec) => Math.max(0, ...rec.slice(1).map((r, i) => Math.abs(r.k - rec[i].k)));
const ON = S.thresholdDb + 10, OFF = -100;
{
  const { rec } = psRun(20, () => OFF);
  check('silence: never playing, intensity 0', rec.every((r) => !r.playing && r.k === 0));
}
{
  const { rec } = psRun(10, () => ON);
  const t = rec.find((r) => r.playing)?.t;
  check('sound: playing after startHold', t != null && Math.abs(t - S.startHold) < 2 * DT, `at ${fmt(t)} s`);
  check('sound: intensity reaches 1 about rampUp later', last(rec).k === 1 && rec.find((r) => r.k === 1).t <= S.startHold + S.rampUp + 2 * DT);
  check('sound: intensity rises smoothly (no step over 1.5 × dt / rampUp)', maxStep(rec) <= 1.5 * DT / S.rampUp + 1e-9, `max step ${fmt(maxStep(rec))}`);
}
{
  const { rec } = psRun(6, (t) => (((t * 2) % 1) < 0.6 ? ON : OFF));   // 0.3 s on, 0.2 s off
  check('sparse intro (0.3 s on / 0.2 s off): still starts playing', rec.some((r) => r.playing), `at ${fmt(rec.find((r) => r.playing)?.t)} s`);
  const { rec: blips } = psRun(6, (t) => ((t % 1) < 0.1 ? ON : OFF));   // a 0.1 s click each second
  check('isolated clicks (0.1 s each second): never start playing', blips.every((r) => !r.playing));
}
{
  const ps = psRun(10, () => ON).ps;
  const { rec } = psRun(6, (t) => (t < 1.2 ? OFF : ON), ps, 10);
  check('1.2 s mid-song stop: stays playing, intensity untouched', rec.every((r) => r.playing && r.k === 1));
  const { rec: quiet } = psRun(60, () => S.thresholdDb - S.hysteresisDb + 1, ps, 16);
  check('quiet passage inside the hysteresis band: stays playing for a minute', quiet.every((r) => r.playing && r.k === 1));
  const { rec: below } = psRun(10, () => S.thresholdDb - 1, new PlayState());
  check('just below the threshold from silence: never starts', below.every((r) => !r.playing));
}
{
  const ps = psRun(10, () => ON).ps;
  const { rec } = psRun(12, () => OFF, ps, 10);
  const t = rec.find((r) => !r.playing)?.t;
  check('gap between songs: silent after stopHold', t != null && Math.abs(t - 10 - S.stopHold) < 2 * DT, `at ${fmt(t - 10)} s`);
  check('gap: intensity eases down (never a step), reaches 0 about rampDown later', last(rec).k === 0 && maxStep(rec) <= 1.5 * DT / S.rampDown + 1e-9, `max step ${fmt(maxStep(rec))}`);
  check('gap: intensity is monotone on the way down', rec.slice(1).every((r, i) => r.k <= rec[i].k));
}
{
  // a song that comes back halfway through the fade: intensity turns around without a jump
  const ps = psRun(10, () => ON).ps;
  const { rec } = psRun(8, (t) => (t < 14 ? OFF : ON), ps, 10);
  const lo = Math.min(...rec.map((r) => r.k));
  check('song back mid-fade: turns around smoothly, never black', lo > 0 && lo < 1 && last(rec).k === 1 && maxStep(rec) <= 1.5 * DT / S.rampUp + 1e-9, `lowest ${fmt(lo)}`);
}

// ---------------------------------------------------------------- the two together: a short gig
{
  const { an, node } = fresh(), ps = new PlayState();
  // 0-5 silence, 5-65 song (kicks; sparse first 4 s; 1.2 s stop at 35; quiet passage 45-55), 65-80 gap, 80-120 song
  const sig = (t) => {
    if (t < 5 || (t >= 65 && t < 80)) return silence();
    if (t < 9 && ((t * 2) % 1) >= 0.6) return silence();
    if (t >= 35 && t < 36.2) return silence();
    if (t >= 45 && t < 55) return music(-44, kickAt(t));
    return music(-20, kickAt(t));
  };
  const rec = run(an, node, 120, sig, { ps });
  const at = (t) => rec.find((r) => Math.abs(r.t - t) < DT / 2);
  check('gig: idle at the start', !at(4).playing && at(4).k === 0);
  check('gig: playing through the sparse intro', at(9).playing, `k ${fmt(at(9).k)}`);
  check('gig: the 1.2 s stop and quiet passage never drop the state', rec.filter((r) => r.t > 9 && r.t < 65).every((r) => r.playing));
  check('gig: silent during the gap, playing again for the second song', !at(75).playing && at(90).playing && at(100).k === 1);
  check('gig: intensity never steps', maxStep(rec) <= 1.5 * DT / Math.min(S.rampUp, S.rampDown) + 1e-9, `max step ${fmt(maxStep(rec))}`);
  check('gig: beats only while music plays', rec.every((r) => !r.beat || sig(r.t).amp > 0));
  check('gig: every value finite and in 0..1', allFinite01(rec));
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
