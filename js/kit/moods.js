import { damp } from '../gfx/math.js';

/** Which named state each Conductor section (audio.section) targets. '' = Conductor off. */
export const DEFAULT_MAP = { intro: 'still', outro: 'still', breakdown: 'still', groove: 'base', build: 'gather', drop: 'full', '': 'base' };

/**
 * Kit v5: section-crossfaded named states. A world describes how it looks in a few moods
 * (`still`, `base`, `gather`, `full`: objects of numbers) and Moods eases between them as
 * the song changes section. Missing states or keys fall back to `base`.
 *
 *   this.moods = new K.Moods({ still: { cam: 4 }, base: { cam: 3 }, full: { cam: 1.5 } }, { slow: ['cam'] });
 *   update: const m = this.moods.update(audio, dt);   // m.cam; this.moods.mood is the target's name
 *
 * Every key eases with tau = ease / 3 (about `ease` seconds to settle). Entering a drop is fast
 * (`dropEase`) except keys in `slow` (camera positions), which never ease faster than 6 s.
 * The first update snaps to the target, and so does the first one after snap(): the style
 * manager calls it when a world comes on screen, so a mid-song switch arrives in the current
 * section's mood instead of easing there on top of the crossfade.
 */
export class Moods {
  constructor(states, { map = {}, ease = 6, dropEase = 1.5, slow = [] } = {}) {
    this.states = states;
    this.map = { ...DEFAULT_MAP, ...map };
    this.ease = ease; this.dropEase = dropEase; this.slow = new Set(slow);
    this.v = {}; this.mood = 'base'; this._init = false;
    // key union per state (base + its own keys), so update() allocates nothing
    this._keys = {};
    const base = states.base || {};
    for (const name of new Set([...Object.keys(states), 'base'])) this._keys[name] = [...new Set([...Object.keys(base), ...Object.keys(states[name] || {})])];
  }
  /** The next update() jumps straight to the current section's mood (no ease). */
  snap() { this._init = false; }
  _state(name) { return this.states[name] || this.states.base || {}; }
  update(audio, dt) {
    const sec = audio?.section || '';
    this.mood = this.map[sec] || this.map[''] || 'base';
    const base = this.states.base || {}, st = this._state(this.mood);
    const keys = this._keys[this.states[this.mood] ? this.mood : 'base'];
    const fast = sec === 'drop';
    for (const k of keys) {
      const target = k in st ? st[k] : base[k];
      if (!this._init || !Number.isFinite(this.v[k])) { this.v[k] = target; continue; }
      let tau = (fast ? this.dropEase : this.ease) / 3;
      if (this.slow.has(k)) tau = Math.max(tau, 6 / 3);
      this.v[k] = damp(this.v[k], target, tau, dt);
    }
    this._init = true;
    return this.v;
  }
}

/** The shared gate values MoodGates eases between (multipliers on k; base = 1 = the world's own look). */
export const GATE_STATES = {
  still:  { light: 0.45, weather: 0.55, world: 0.7 },
  base:   { light: 1,    weather: 1,    world: 1 },
  gather: { light: 1.25, weather: 1.2,  world: 1.12 },
  full:   { light: 1.5,  weather: 1.4,  world: 1.3 },
};

/**
 * Kit v9: the quick way to give a world section moods without bespoke states. Three gated
 * intensities, each clamp(k × gate) with the gate eased by section through K.Moods:
 *   .light    lamps, windows, glows, things that light up one by one
 *   .weather  particles, storms, mist amounts
 *   .world    the world's big transform (rust, warp, eclipse, power coming on)
 * Feed them into stage() in place of k (`K.stage(this.g.light, 0.2, 0.6)`), never multiply stage()'s
 * output. At a breakdown the world dims and calms (still), a build gathers, a drop opens fully;
 * groove and Conductor off give exactly the old look (all gates 1). k = 0 stays calm (0 × gate).
 * `states` overrides per world: `new K.MoodGates({ still: { light: 0.3 } })`; opts go to Moods.
 *
 *   this.g = new K.MoodGates();
 *   update: this.g.update(audio, k, dt);   // then this.g.light / .weather / .world (also .m = raw gates)
 */
export class MoodGates extends Moods {
  constructor(states = {}, opts = {}) {
    const merged = {};
    for (const name of new Set([...Object.keys(GATE_STATES), ...Object.keys(states)])) merged[name] = { ...GATE_STATES[name], ...states[name] };
    super(merged, { dropEase: 3, ...opts });
    this.light = 0; this.weather = 0; this.world = 0; this.m = null;
  }
  update(audio, k, dt) {
    const m = this.m = super.update(audio, dt);
    const c = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
    this.light = c(k * m.light); this.weather = c(k * m.weather); this.world = c(k * m.world);
    return this;
  }
}
