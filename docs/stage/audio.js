// Positions are in stage metres on the XZ plane. Keep this module independent of Three.js.
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const safeHz = (hz) => clamp(hz, 20, 18000);
const safeGain = (value) => Math.max(0.0001, value);

export const DEFAULT_VOLUME = 0.65;
export const MAX_VOICES = 20;
const VOICE_LIMIT = [12, 16, MAX_VOICES];
const NEAR = 2;
const FAR = 42;
const RELEASE = 0.024;

export function distanceGain(distance) {
  const t = clamp((distance - NEAR) / (FAR - NEAR), 0, 1);
  return 1 - t * t * (3 - 2 * t);
}

export function spatialMix(listener, source) {
  const dx = source.x - listener.x;
  const dz = source.z - listener.z;
  const distance = Math.hypot(dx, dz);
  let weight = 1;
  if (listener.slot != null) {
    if (source.slot === listener.slot) weight = 1.2;
    else if (source.team === listener.team) weight = 0.88;
    else weight = 0.72;
  }
  const lateral = dx * listener.rightX + dz * listener.rightZ;
  return { gain: distanceGain(distance) * weight, pan: clamp(lateral / Math.max(8, distance), -1, 1) };
}

// Declarative synthesis primitives: oscillator (with optional FM, filter, LFO) and filtered white/pink noise.
const osc = (wave, freq, opts = {}) => ({ kind: 'osc', wave, freq, level: 1, delay: 0, ...opts });
const noise = (color, filter, opts = {}) => ({ kind: 'noise', color, filter, level: 1, delay: 0, ...opts });
const cue = (priority, gain, cooldown, duration, layers, sustain = false) =>
  ({ priority, gain, cooldown, duration, layers, sustain });

// Sound families organized by game role so players can distinguish mechanics by ear:
// 1. Arcane / Energy bolts        : airy glass-pluck & clean plasma pop
// 2. Sniper heavy railgun         : crisp mechanical bolt-action cocking (no alarm) + velvety focused rail thump
// 3. Fatal laser cannon           : reactor ignition -> heavy sub-punch & long smooth downward falloff -> cooling tail
// 4. Melee blade & Phantom shadow : cold air-tearing slashes, inharmonic steel glint, hollow void whoosh
// 5. Magic trap                   : clockwork deploy click + twin crystal sonar pings + violet crystal snare burst
// 6. Healing, shields & blessing  : warm musical D-major/Lydian chimes, glass-dome resonance, angelic chord bloom
// 7. Control, stun & death lock   : concussive dizzy temple-bell, dark cathedral tritone toll, abyssal howl
// 8. Mobility & arena feedback    : kinetic air bursts, wooden-crate wall knocks, crisp parry & takedown chimes
const SOUNDS = {
  // --- 1. Energy / Arcane Bolts ---
  energy: cue(0, 0.14, 0.068, 0.14, [
    osc('sine', [880, 290], { level: 0.56, dur: 0.065, attack: 0.002, fm: { ratio: 2.5, index: 190, indexEnd: 2 } }),
    osc('sine', [460, 165], { level: 0.78, dur: 0.13, attack: 0.004, filter: { type: 'lowpass', freq: [2200, 620], Q: 0.9 } }),
    noise('pink', { type: 'bandpass', freq: [1900, 720], Q: 1.5 }, { level: 0.22, dur: 0.055, attack: 0.002 }),
  ]),
  overload: cue(1, 0.155, 0.085, 0.17, [
    osc('sine', { points: [[0, 195], [0.028, 86], [0.12, 58]] }, { level: 0.56, dur: 0.12, attack: 0.002 }),
    osc('sawtooth', [580, 190], { level: 0.36, dur: 0.155, attack: 0.003, filter: { type: 'lowpass', freq: [1850, 420], Q: 1.7 } }),
    osc('sine', [1040, 340], { level: 0.28, dur: 0.085, attack: 0.002, fm: { ratio: 3.0, index: 175, indexEnd: 8 } }),
    noise('pink', { type: 'bandpass', freq: [1950, 680], Q: 1.4 }, { level: 0.20, dur: 0.075, attack: 0.002 }),
  ]),
  overloadReady: cue(1, 0.22, 0.075, 0.36, [
    osc('sawtooth', [165, 510], { level: 0.48, dur: 0.25, attack: 0.015, filter: { type: 'lowpass', freq: [420, 2600], Q: 2.4 } }),
    noise('pink', { type: 'bandpass', freq: [650, 2400], Q: 1.8 }, { level: 0.30, dur: 0.22, attack: 0.015 }),
    osc('sine', 659.25, { level: 0.62, delay: 0.17, dur: 0.18, attack: 0.003, fm: { ratio: 2.0, index: 120, indexEnd: 4 } }),
    osc('sine', 987.77, { level: 0.44, delay: 0.19, dur: 0.16, attack: 0.003 }),
  ]),

  // --- 2. Sniper Heavy Railgun (Mechanical Bolt Cocking + Soft Focused Rail Thump) ---
  sniperCharge: cue(2, 0.36, 0.055, 0.23, [
    // Crisp mechanical bolt-slide "ka-" (fuller mid-body so distant/other views clearly hear it)
    noise('white', { type: 'bandpass', freq: [2600, 1450], Q: 2.6 }, { level: 0.62, dur: 0.045, attack: 0.001 }),
    osc('triangle', [620, 340], { level: 0.72, dur: 0.044, attack: 0.001, fm: { ratio: 2.75, index: 420, indexEnd: 10 } }),
    // Tight bolt lock-in "-chak!"
    noise('white', { type: 'bandpass', freq: [3300, 1850], Q: 3.0 }, { level: 0.74, delay: 0.066, dur: 0.056, attack: 0.001 }),
    osc('triangle', [1120, 680], { level: 0.74, delay: 0.066, dur: 0.058, attack: 0.001, fm: { ratio: 1.85, index: 310, indexEnd: 6 } }),
    // Brief subtle magnetic rail settle (short and non-alarming)
    osc('sine', [260, 390], { level: 0.34, delay: 0.074, dur: 0.145, attack: 0.014, filter: { type: 'lowpass', freq: 1100, Q: 1.0 } }),
  ]),
  sniper: cue(2, 0.30, 0.055, 0.36, [
    // Focused kinetic chest-thump without harsh explosion
    osc('sine', { points: [[0, 270], [0.026, 88], [0.19, 46]] }, { level: 0.92, dur: 0.20, attack: 0.002 }),
    // Silky supersonic rail air-pierce (pink noise softly shaped, never grating)
    noise('pink', { type: 'lowpass', freq: [3100, 420], Q: 1.5 }, {
      level: 0.64, dur: 0.13, attack: 0.002, filter2: { type: 'highpass', freq: 240, Q: 0.7 },
    }),
    noise('white', { type: 'bandpass', freq: [1650, 560], Q: 2.0 }, { level: 0.24, dur: 0.095, attack: 0.002 }),
    // Smooth penetrating convergence tail
    osc('triangle', { points: [[0, 860], [0.055, 310], [0.34, 138]] }, {
      level: 0.48, delay: 0.004, dur: 0.34, attack: 0.004, tail: [0.09, 0.18],
      filter: { type: 'lowpass', freq: [1850, 360], Q: 1.3 },
    }),
  ]),
  sniperDouble: cue(2, 0.31, 0.055, 0.38, [
    osc('sine', { points: [[0, 310], [0.024, 98], [0.19, 52]] }, { level: 0.88, dur: 0.20, attack: 0.002 }),
    noise('pink', { type: 'lowpass', freq: [3500, 480], Q: 1.6 }, {
      level: 0.58, dur: 0.12, attack: 0.002, filter2: { type: 'highpass', freq: 280, Q: 0.7 },
    }),
    osc('triangle', { points: [[0, 1080], [0.055, 390], [0.35, 168]] }, {
      level: 0.50, delay: 0.003, dur: 0.35, attack: 0.003, tail: [0.09, 0.20],
      filter: { type: 'lowpass', freq: [2200, 420], Q: 1.4 },
    }),
    // Bright harmonic twin-rail shimmer
    osc('sine', [1320, 420], { level: 0.30, delay: 0.005, dur: 0.24, attack: 0.003, fm: { ratio: 2.0, index: 110, indexEnd: 4 } }),
  ]),
  doubleReady: cue(1, 0.23, 0.070, 0.28, [
    noise('white', { type: 'bandpass', freq: [3100, 1900], Q: 3.6 }, { level: 0.46, dur: 0.032, attack: 0.001 }),
    osc('sine', [920, 620], { level: 0.50, dur: 0.045, attack: 0.001, fm: { ratio: 2.6, index: 260, indexEnd: 5 } }),
    noise('white', { type: 'bandpass', freq: [3600, 2200], Q: 3.8 }, { level: 0.54, delay: 0.082, dur: 0.036, attack: 0.001 }),
    osc('sine', 587.33, { level: 0.48, delay: 0.082, dur: 0.15, attack: 0.002, fm: { ratio: 2.0, index: 95, indexEnd: 3 } }),
    osc('sine', 880, { level: 0.40, delay: 0.13, dur: 0.14, attack: 0.003 }),
  ]),

  // --- 3. Fatal Laser Cannon (Massive Ignition Impact + Weighty Smooth Falloff + Cooling Tail) ---
  laserCharge: cue(2, 0.29, 0.075, 0.48, [
    osc('sine', [66, 148], { level: 0.78, dur: 0.46, attack: 0.035 }),
    osc('sawtooth', [112, 360], { level: 0.44, dur: 0.46, attack: 0.04, filter: { type: 'lowpass', freq: [260, 1650], Q: 2.4 } }),
    noise('pink', { type: 'bandpass', freq: [300, 1550], Q: 1.5 }, { level: 0.42, dur: 0.44, attack: 0.04 }),
  ]),
  laserChargeHum: cue(2, 0.17, 0.065, 0.92, [
    osc('sawtooth', [124, 285], {
      level: 0.52, filter: { type: 'lowpass', freq: [360, 1850], Q: 2.2 }, lfo: { rate: 7.5, depth: 0.22, target: 'gain' },
    }),
    osc('sine', [186, 428], { level: 0.46, lfo: { rate: 7.5, depth: 0.18, target: 'gain' } }),
    osc('sine', [62, 118], { level: 0.55 }),
  ], true),
  laser: cue(2, 0.37, 0.080, 1.05, [
    // Heavy sub-bass shockwave impact on fire
    osc('sine', { points: [[0, 175], [0.036, 58], [0.28, 34]] }, { level: 1.0, dur: 0.30, attack: 0.002 }),
    // Full-bodied plasma eruption transient (warm pink roar, never shrill)
    noise('pink', { type: 'lowpass', freq: { points: [[0, 4200], [0.11, 960], [0.36, 220]] }, Q: 1.7 }, {
      level: 0.78, dur: 0.38, attack: 0.002,
    }),
    // Weighty sweeping energy descent (smooth, resonant falloff)
    osc('sawtooth', { points: [[0, 520], [0.15, 295], [0.52, 142], [1.02, 76]] }, {
      level: 0.62, delay: 0.008, dur: 1.02, attack: 0.008, tail: [0.22, 0.34],
      filter: { type: 'lowpass', freq: { points: [[0, 2900], [0.18, 1250], [0.60, 420], [1.02, 180]] }, Q: 2.4 },
    }),
    // Harmonic plasma overtone tail for unmistakable ultimate scale
    osc('triangle', { points: [[0, 1040], [0.16, 560], [0.88, 165]] }, {
      level: 0.34, delay: 0.012, dur: 0.88, attack: 0.010, tail: [0.24, 0.16],
      fm: { ratio: 1.5, index: 140, indexEnd: 6 },
      filter: { type: 'lowpass', freq: [2600, 380], Q: 1.1 },
    }),
  ]),
  laserHum: cue(2, 0.19, 0.065, 0.90, [
    osc('sine', 78, { level: 0.68 }),
    osc('sawtooth', 156, {
      level: 0.44, filter: { type: 'lowpass', freq: 680, Q: 1.8 }, lfo: { rate: 5.2, depth: 0.16, target: 'gain' },
    }),
    osc('sawtooth', 158.2, { level: 0.36, filter: { type: 'lowpass', freq: 620, Q: 1.4 } }),
    noise('pink', { type: 'bandpass', freq: 920, Q: 1.1 }, { level: 0.24, lfo: { rate: 4.0, depth: 180, target: 'filter' } }),
  ], true),
  laserEnd: cue(2, 0.25, 0.075, 0.68, [
    osc('sawtooth', { points: [[0, 245], [0.22, 128], [0.66, 56]] }, {
      level: 0.56, dur: 0.66, attack: 0.008,
      filter: { type: 'lowpass', freq: [1050, 145], Q: 2.0 },
    }),
    osc('sine', [122, 44], { level: 0.72, dur: 0.64, attack: 0.008 }),
    noise('pink', { type: 'bandpass', freq: [1150, 230], Q: 1.4 }, { level: 0.36, dur: 0.56, attack: 0.008 }),
  ]),

  // --- 4. Melee Blade & Phantom Shadow (Cold Air-Tear, Steel Glint, Dark Void) ---
  blade: cue(0, 0.18, 0.050, 0.16, [
    noise('white', { type: 'bandpass', freq: [3400, 680], Q: 1.8 }, { level: 0.72, dur: 0.115, attack: 0.003 }),
    noise('pink', { type: 'bandpass', freq: [560, 190], Q: 1.1 }, { level: 0.42, dur: 0.14, attack: 0.004 }),
    osc('sine', [1480, 620], { level: 0.32, dur: 0.085, attack: 0.002, fm: { ratio: 3.17, index: 260, indexEnd: 4 } }),
  ]),
  bladeHeavy: cue(1, 0.26, 0.055, 0.27, [
    noise('white', { type: 'bandpass', freq: [3900, 520], Q: 1.6 }, { level: 0.76, dur: 0.19, attack: 0.003 }),
    noise('pink', { type: 'bandpass', freq: [960, 210], Q: 1.2 }, { level: 0.58, dur: 0.23, attack: 0.004 }),
    osc('triangle', [1180, 380], { level: 0.46, dur: 0.22, attack: 0.002, fm: { ratio: 2.76, index: 420, indexEnd: 10 } }),
    osc('sine', [215, 62], { level: 0.72, dur: 0.15, attack: 0.002 }),
  ]),
  bladeReady: cue(1, 0.23, 0.070, 0.32, [
    // Cold sword-draw / steel unsheathe ring
    noise('white', { type: 'bandpass', freq: [1900, 4800], Q: 3.2 }, { level: 0.44, dur: 0.16, attack: 0.012 }),
    osc('sine', [1660, 1740], { level: 0.48, delay: 0.025, dur: 0.28, attack: 0.006, fm: { ratio: 2.41, index: 95, indexEnd: 2 } }),
    osc('sine', 2840, { level: 0.22, delay: 0.035, dur: 0.25, attack: 0.006 }),
  ]),
  crit: cue(1, 0.25, 0.065, 0.25, [
    noise('white', { type: 'bandpass', freq: [4200, 1750], Q: 2.8 }, { level: 0.48, dur: 0.034, attack: 0.001 }),
    osc('sine', [210, 74], { level: 0.62, dur: 0.085, attack: 0.002 }),
    osc('sine', 1567.98, { level: 0.54, dur: 0.21, attack: 0.002, fm: { ratio: 2.0, index: 120, indexEnd: 3 } }),
    osc('sine', 2349.32, { level: 0.34, delay: 0.018, dur: 0.21, attack: 0.002 }),
  ]),
  phantomCharge: cue(2, 0.27, 0.075, 0.34, [
    // Inhaling void suction + hollow spectral shimmer
    noise('pink', { type: 'bandpass', freq: [260, 2100], Q: 2.2 }, { level: 0.76, dur: 0.26, attack: 0.14 }),
    osc('sine', [349.23, 523.25], { level: 0.48, dur: 0.32, attack: 0.03, fm: { ratio: 1.5, index: 85, indexEnd: 15 } }),
    osc('sine', [185, 130], { level: 0.42, dur: 0.28, attack: 0.02 }),
  ]),
  phantomHum: cue(2, 0.16, 0.065, 0.56, [
    noise('pink', { type: 'bandpass', freq: [540, 1380], Q: 2.5 }, {
      level: 0.68, lfo: { rate: 6.2, depth: 240, target: 'filter' },
    }),
    osc('sine', [146.8, 174.6], { level: 0.48, lfo: { rate: 6.2, depth: 0.22, target: 'gain' } }),
    osc('triangle', [293.7, 349.2], { level: 0.26, filter: { type: 'lowpass', freq: 850, Q: 1.2 } }),
  ], true),
  phantom: cue(2, 0.34, 0.075, 0.36, [
    // Vacuum shadow-blink pop
    osc('sine', { points: [[0, 195], [0.032, 52], [0.14, 38]] }, { level: 0.88, dur: 0.15, attack: 0.002 }),
    noise('pink', { type: 'bandpass', freq: [1750, 260], Q: 1.6 }, { level: 0.56, dur: 0.14, attack: 0.002 }),
    // First lethal cold cross-slash
    noise('white', { type: 'bandpass', freq: [4300, 560], Q: 2.0 }, { level: 0.78, delay: 0.015, dur: 0.18, attack: 0.002 }),
    osc('sine', [1880, 480], { level: 0.54, delay: 0.015, dur: 0.20, attack: 0.002, fm: { ratio: 3.14, index: 440, indexEnd: 8 } }),
    // Second ghostly echo-slash
    noise('white', { type: 'bandpass', freq: [3200, 680], Q: 2.4 }, { level: 0.50, delay: 0.09, dur: 0.17, attack: 0.002 }),
    osc('sine', [1280, 520], { level: 0.36, delay: 0.09, dur: 0.22, attack: 0.002, fm: { ratio: 2.75, index: 220, indexEnd: 4 } }),
  ]),
  phantomMiss: cue(1, 0.19, 0.080, 0.26, [
    noise('pink', { type: 'bandpass', freq: [1450, 360], Q: 1.9 }, { level: 0.68, dur: 0.23, attack: 0.01 }),
    osc('sine', [360, 148], { level: 0.44, dur: 0.24, attack: 0.01 }),
  ]),

  // --- 5. Magic Trap (Distinctive Arcane Mechanism Deploy, Sonar Warning & Crystal Snare Burst) ---
  trapCharge: cue(2, 0.30, 0.055, 0.47, [
    // 1. Mechanical/rune ground deploy click + hollow arcane mallet clink
    noise('white', { type: 'bandpass', freq: [3600, 1850], Q: 4.2 }, { level: 0.50, dur: 0.028, attack: 0.001 }),
    osc('sine', [165, 78], { level: 0.58, dur: 0.085, attack: 0.002 }),
    osc('sine', 587.33, { level: 0.66, dur: 0.12, attack: 0.002, fm: { ratio: 2.756, index: 300, indexEnd: 6 } }),
    // 2. First arcane sonar warning ping
    osc('sine', 880, { level: 0.58, delay: 0.145, dur: 0.13, attack: 0.002, fm: { ratio: 2.0, index: 95, indexEnd: 2 } }),
    osc('sine', 1318.51, { level: 0.30, delay: 0.145, dur: 0.12, attack: 0.002 }),
    // 3. Second rising warning ping leading right into detonation
    osc('sine', 1174.66, { level: 0.66, delay: 0.295, dur: 0.165, attack: 0.002, fm: { ratio: 2.0, index: 120, indexEnd: 3 } }),
    osc('sine', 1760, { level: 0.34, delay: 0.295, dur: 0.155, attack: 0.002 }),
  ]),
  trapHum: cue(2, 0.14, 0.055, 0.48, [
    // Shimmering violet crystal rune pulse under the contracting ground circle
    osc('sine', [440, 587.33], { level: 0.52, lfo: { rate: 11.5, depth: 0.34, target: 'gain' } }),
    osc('sine', [659.25, 880], { level: 0.38, lfo: { rate: 11.5, depth: 0.30, target: 'gain' } }),
    noise('white', { type: 'bandpass', freq: [1600, 2600], Q: 3.4 }, { level: 0.14 }),
  ], true),
  trap: cue(2, 0.31, 0.055, 0.36, [
    // Crisp arcane rune jaw-snap + shattering violet crystal burst
    osc('sine', { points: [[0, 240], [0.03, 76], [0.16, 52]] }, { level: 0.76, dur: 0.17, attack: 0.002 }),
    noise('white', { type: 'bandpass', freq: [3200, 960], Q: 2.3 }, { level: 0.54, dur: 0.15, attack: 0.002 }),
    noise('pink', { type: 'bandpass', freq: [1450, 420], Q: 1.6 }, { level: 0.46, dur: 0.21, attack: 0.002 }),
    osc('sine', 932.33, { level: 0.62, delay: 0.008, dur: 0.31, attack: 0.002, fm: { ratio: 2.756, index: 280, indexEnd: 8 } }),
    osc('sine', 1396.91, { level: 0.40, delay: 0.018, dur: 0.29, attack: 0.002, fm: { ratio: 2.0, index: 110, indexEnd: 3 } }),
  ]),
  trapHit: cue(2, 0.34, 0.055, 0.42, [
    // Empowered crystal snare lock when trap catches a target
    osc('sine', { points: [[0, 255], [0.03, 82], [0.17, 52]] }, { level: 0.80, dur: 0.18, attack: 0.002 }),
    noise('white', { type: 'bandpass', freq: [3600, 1100], Q: 2.5 }, { level: 0.58, dur: 0.16, attack: 0.002 }),
    osc('sine', 932.33, { level: 0.62, delay: 0.006, dur: 0.34, attack: 0.002, fm: { ratio: 2.756, index: 300, indexEnd: 10 } }),
    osc('sine', 1174.66, { level: 0.56, delay: 0.022, dur: 0.36, attack: 0.002, fm: { ratio: 2.0, index: 140, indexEnd: 4 } }),
    osc('sine', 1760, { level: 0.42, delay: 0.045, dur: 0.34, attack: 0.003 }),
  ]),

  // --- 6. Healing, Shields, Defense & Blessing (Warm Musical Chords & Crystalline Glass) ---
  heal: cue(1, 0.115, 0.110, 0.34, [
    osc('sine', 523.25, { level: 0.46, dur: 0.22, attack: 0.026, fm: { ratio: 2.0, index: 14, indexEnd: 1 }, filter: { type: 'lowpass', freq: 1400, Q: 0.7 } }),
    osc('sine', 659.25, { level: 0.38, delay: 0.055, dur: 0.24, attack: 0.026, filter: { type: 'lowpass', freq: 1400, Q: 0.7 } }),
    osc('sine', 783.99, { level: 0.30, delay: 0.105, dur: 0.23, attack: 0.026, filter: { type: 'lowpass', freq: 1400, Q: 0.7 } }),
  ]),
  bless: cue(2, 0.30, 0.120, 0.74, [
    // Radiant uplifting Dmaj9 choir/harp arpeggio bloom
    osc('sine', 293.66, { level: 0.58, dur: 0.68, attack: 0.035 }),
    osc('triangle', 440, { level: 0.44, delay: 0.045, dur: 0.64, attack: 0.025, filter: { type: 'lowpass', freq: 1500, Q: 0.8 } }),
    osc('sine', 587.33, { level: 0.56, delay: 0.09, dur: 0.60, attack: 0.020, fm: { ratio: 2.0, index: 48, indexEnd: 2 } }),
    osc('sine', 739.99, { level: 0.48, delay: 0.145, dur: 0.56, attack: 0.020 }),
    osc('sine', 1108.73, { level: 0.34, delay: 0.205, dur: 0.51, attack: 0.024 }),
    osc('sine', 1318.51, { level: 0.26, delay: 0.255, dur: 0.46, attack: 0.024 }),
  ]),
  shield: cue(1, 0.22, 0.070, 0.35, [
    // Glassy hex-barrier beacon engage
    osc('sine', [392, 587.33], { level: 0.60, dur: 0.28, attack: 0.012, fm: { ratio: 3.0, index: 88, indexEnd: 4 } }),
    osc('sine', [587.33, 880], { level: 0.40, delay: 0.04, dur: 0.29, attack: 0.015 }),
    noise('pink', { type: 'bandpass', freq: [850, 1750], Q: 2.2 }, { level: 0.18, dur: 0.24, attack: 0.02 }),
  ]),
  shieldUp: cue(1, 0.21, 0.070, 0.28, [
    // Crystalline barrier dome lock-in when shield activates
    osc('sine', [329.63, 523.25], { level: 0.64, dur: 0.22, attack: 0.004 }),
    osc('sine', 1046.5, { level: 0.44, delay: 0.02, dur: 0.24, attack: 0.004, fm: { ratio: 2.0, index: 75, indexEnd: 2 } }),
  ]),
  field: cue(1, 0.23, 0.070, 0.30, [
    // Hexagonal deflect force-wall snapping open
    noise('pink', { type: 'bandpass', freq: [520, 2350], Q: 2.6 }, { level: 0.56, dur: 0.22, attack: 0.008 }),
    osc('triangle', [349.23, 523.25], { level: 0.56, dur: 0.26, attack: 0.006, filter: { type: 'lowpass', freq: [900, 2700], Q: 1.6 } }),
    osc('sine', [523.25, 783.99], { level: 0.36, delay: 0.03, dur: 0.25, attack: 0.008 }),
  ]),
  growth: cue(1, 0.24, 0.070, 0.38, [
    // Deep, weighty organic power-up swell
    osc('sawtooth', [82.41, 164.81], { level: 0.58, dur: 0.36, attack: 0.03, filter: { type: 'lowpass', freq: [220, 960], Q: 1.8 } }),
    osc('sine', [123.47, 246.94], { level: 0.56, delay: 0.03, dur: 0.34, attack: 0.03 }),
    noise('pink', { type: 'lowpass', freq: [340, 820], Q: 1.2 }, { level: 0.24, dur: 0.30, attack: 0.03 }),
  ]),

  // --- 7. Control, Stun & Death Sentence (Authoritative, Unmistakable, Non-Piercing) ---
  stun: cue(2, 0.28, 0.070, 0.35, [
    // Concussive thud + wobbling dizzy bell beating (~26Hz organic daze)
    osc('sine', [180, 62], { level: 0.72, dur: 0.11, attack: 0.002 }),
    osc('sine', [524, 462], { level: 0.58, dur: 0.33, attack: 0.004 }),
    osc('sine', [550, 486], { level: 0.52, dur: 0.33, attack: 0.004 }),
    osc('sine', [1048, 890], { level: 0.22, dur: 0.22, attack: 0.004, fm: { ratio: 2.0, index: 65, indexEnd: 2 } }),
  ]),
  deathLock: cue(2, 0.31, 0.080, 0.48, [
    // Solemn dark cathedral tritone-bell toll
    osc('sine', 220, {
      level: 0.74, dur: 0.45, attack: 0.005,
      fm: { ratio: 1.414, index: 210, indexEnd: 14 },
      filter: { type: 'lowpass', freq: [1500, 380], Q: 1.4 },
    }),
    osc('sine', 164.81, { level: 0.62, delay: 0.14, dur: 0.33, attack: 0.008 }),
    osc('sine', 174.61, { level: 0.32, delay: 0.14, dur: 0.31, attack: 0.012 }),
  ]),
  deathHum: cue(2, 0.16, 0.065, 0.72, [
    // Ominous pulsing gravitational dread
    osc('sine', [92, 118], { level: 0.68, lfo: { rate: 4.5, depth: 0.28, target: 'gain' } }),
    osc('triangle', [130, 167], {
      level: 0.44, filter: { type: 'lowpass', freq: 440, Q: 1.8 }, lfo: { rate: 4.5, depth: 0.24, target: 'gain' },
    }),
  ], true),
  deathFire: cue(2, 0.35, 0.080, 0.58, [
    // Abyssal booming launch + eerie resonant orb howl
    osc('sine', { points: [[0, 155], [0.04, 52], [0.28, 36]] }, { level: 0.94, dur: 0.30, attack: 0.002 }),
    noise('pink', { type: 'lowpass', freq: [1500, 190], Q: 1.6 }, { level: 0.66, dur: 0.28, attack: 0.003 }),
    osc('sawtooth', [360, 116], {
      level: 0.52, delay: 0.01, dur: 0.55, attack: 0.01,
      filter: { type: 'bandpass', freq: [960, 270], Q: 3.0 },
    }),
    osc('sine', [540, 188], { level: 0.36, delay: 0.012, dur: 0.52, attack: 0.01, fm: { ratio: 1.414, index: 165, indexEnd: 8 } }),
  ]),

  // --- 8. Mobility (Airy, Sleek, Kinetic) ---
  dash: cue(1, 0.20, 0.065, 0.20, [
    noise('pink', { type: 'bandpass', freq: [1450, 360], Q: 1.4 }, { level: 0.78, dur: 0.18, attack: 0.004 }),
    noise('white', { type: 'bandpass', freq: [2600, 920], Q: 1.8 }, { level: 0.34, dur: 0.08, attack: 0.002 }),
    osc('sine', [155, 72], { level: 0.42, dur: 0.07, attack: 0.002 }),
  ]),
  stealth: cue(1, 0.20, 0.075, 0.35, [
    noise('pink', { type: 'bandpass', freq: { points: [[0, 420], [0.14, 1950], [0.33, 760]] }, Q: 2.4 }, {
      level: 0.60, dur: 0.33, attack: 0.045,
    }),
    osc('sine', [620, 290], { level: 0.42, dur: 0.32, attack: 0.045 }),
    osc('sine', [930, 435], { level: 0.24, delay: 0.02, dur: 0.30, attack: 0.045 }),
  ]),
  haste: cue(1, 0.21, 0.075, 0.30, [
    noise('pink', { type: 'bandpass', freq: [620, 2250], Q: 1.6 }, { level: 0.46, dur: 0.24, attack: 0.015 }),
    osc('triangle', [329.63, 493.88], { level: 0.50, dur: 0.20, attack: 0.01, filter: { type: 'lowpass', freq: 1800, Q: 0.9 } }),
    osc('sine', [493.88, 659.25], { level: 0.44, delay: 0.065, dur: 0.22, attack: 0.01 }),
  ]),

  // --- 9. Impacts, Parry, Kills, Zone & Items ---
  hit: cue(0, 0.14, 0.075, 0.11, [
    osc('sine', [168, 58], { level: 0.82, dur: 0.09, attack: 0.002 }),
    noise('pink', { type: 'bandpass', freq: [960, 380], Q: 1.3 }, { level: 0.42, dur: 0.06, attack: 0.002 }),
  ]),
  wall: cue(0, 0.12, 0.085, 0.10, [
    // Hollow wooden-crate knock matching the sunlit arena obstacles
    osc('sine', [290, 138], { level: 0.62, dur: 0.062, attack: 0.002, fm: { ratio: 2.4, index: 175, indexEnd: 4 } }),
    noise('pink', { type: 'bandpass', freq: [1220, 480], Q: 2.2 }, { level: 0.54, dur: 0.052, attack: 0.001 }),
  ]),
  deflect: cue(1, 0.26, 0.065, 0.27, [
    // Crisp metallic-energy parry ricochet
    noise('white', { type: 'bandpass', freq: [3500, 1650], Q: 2.6 }, { level: 0.42, dur: 0.052, attack: 0.001 }),
    osc('sine', [1280, 1620], { level: 0.58, dur: 0.24, attack: 0.002, fm: { ratio: 2.75, index: 240, indexEnd: 4 } }),
    osc('triangle', { points: [[0, 960], [0.06, 1820], [0.22, 720]] }, {
      level: 0.48, dur: 0.22, attack: 0.002, filter: { type: 'lowpass', freq: 3400, Q: 1.1 },
    }),
  ]),
  kill: cue(1, 0.26, 0.120, 0.42, [
    osc('sine', [148, 56], { level: 0.66, dur: 0.12, attack: 0.002 }),
    osc('sine', 587.33, { level: 0.62, dur: 0.28, attack: 0.004, fm: { ratio: 2.0, index: 85, indexEnd: 2 } }),
    osc('sine', 880, { level: 0.58, delay: 0.075, dur: 0.34, attack: 0.004, fm: { ratio: 2.0, index: 65, indexEnd: 2 } }),
  ]),
  wiped: cue(1, 0.28, 0.300, 0.62, [
    osc('sawtooth', [146.83, 110], { level: 0.52, dur: 0.58, attack: 0.015, filter: { type: 'lowpass', freq: [1100, 280], Q: 1.5 } }),
    osc('sine', [220, 164.81], { level: 0.52, delay: 0.06, dur: 0.54, attack: 0.015 }),
    osc('sine', [293.66, 220], { level: 0.38, delay: 0.12, dur: 0.48, attack: 0.015 }),
    noise('pink', { type: 'bandpass', freq: [900, 320], Q: 1.2 }, { level: 0.28, dur: 0.42, attack: 0.015 }),
  ]),
  zone: cue(1, 0.22, 0.480, 0.42, [
    osc('sine', 440, { level: 0.62, dur: 0.28, attack: 0.006, fm: { ratio: 2.0, index: 55, indexEnd: 2 } }),
    osc('sine', 659.25, { level: 0.56, delay: 0.085, dur: 0.32, attack: 0.006, fm: { ratio: 2.0, index: 45, indexEnd: 2 } }),
  ]),
  itemHp: cue(1, 0.21, 0.160, 0.34, [
    osc('sine', 523.25, { level: 0.58, dur: 0.18, attack: 0.005 }),
    osc('sine', 659.25, { level: 0.54, delay: 0.068, dur: 0.20, attack: 0.005 }),
    osc('sine', 783.99, { level: 0.52, delay: 0.136, dur: 0.20, attack: 0.005, fm: { ratio: 2.0, index: 40, indexEnd: 2 } }),
  ]),
  itemSp: cue(1, 0.22, 0.160, 0.38, [
    osc('sine', 587.33, { level: 0.56, dur: 0.18, attack: 0.004, fm: { ratio: 2.0, index: 70, indexEnd: 2 } }),
    osc('sine', 880, { level: 0.54, delay: 0.068, dur: 0.22, attack: 0.004, fm: { ratio: 2.0, index: 65, indexEnd: 2 } }),
    osc('sine', 1174.66, { level: 0.48, delay: 0.136, dur: 0.24, attack: 0.004 }),
  ]),

  // --- 10. Mortar Artillery (Hollow Tube Launch Thump + Earth-Shaking Detonation) ---
  mortarFire: cue(2, 0.40, 0.150, 0.48, [
    // Deep hollow tube "THOOMP!" resonance
    osc('sine', { points: [[0, 158], [0.038, 72], [0.24, 42]] }, { level: 1.0, dur: 0.26, attack: 0.002 }),
    // Metallic mortar breech ring / recoil knock
    osc('triangle', [245, 96], { level: 0.62, dur: 0.15, attack: 0.002, fm: { ratio: 1.65, index: 165, indexEnd: 6 } }),
    // Compressed propellant muzzle blast
    noise('pink', { type: 'bandpass', freq: [920, 260], Q: 1.35 }, { level: 0.72, dur: 0.20, attack: 0.002 }),
    // Brief shell ascent whistle leaving the barrel
    osc('sine', [520, 960], {
      level: 0.20, delay: 0.045, dur: 0.36, attack: 0.03,
      filter: { type: 'bandpass', freq: [700, 1200], Q: 2.2 },
    }),
  ]),
  mortarBlast: cue(2, 0.52, 0.180, 1.92, [
    // Deep earth-shaking sub-bass artillery shockwave (lower pitch floor for weighty boom)
    osc('sine', { points: [[0, 96], [0.055, 36], [0.58, 19]] }, { level: 1.0, dur: 0.64, attack: 0.002 }),
    // Secondary chest-thump low harmonic punch
    osc('triangle', { points: [[0, 132], [0.08, 48], [0.42, 24]] }, {
      level: 0.62, dur: 0.46, attack: 0.002,
      filter: { type: 'lowpass', freq: [420, 95], Q: 1.4 },
    }),
    // Darker blast transient crack (less harsh hiss, heavier low-mid crunch)
    noise('white', { type: 'bandpass', freq: [1650, 320], Q: 1.2 }, { level: 0.56, dur: 0.16, attack: 0.001 }),
    // Heavy low explosive body
    osc('sawtooth', { points: [[0, 128], [0.14, 52], [0.56, 26]] }, {
      level: 0.48, dur: 0.58, attack: 0.003,
      filter: { type: 'lowpass', freq: [480, 92], Q: 1.5 },
    }),
    // Primary rolling artillery thunder tail
    noise('pink', { type: 'lowpass', freq: { points: [[0, 2100], [0.12, 540], [0.58, 165], [1.28, 72]] }, Q: 1.25 }, {
      level: 0.90, dur: 1.32, attack: 0.002, tail: [0.30, 0.46],
    }),
    // Reverberant valley echo 1 (delayed low reflection)
    noise('pink', { type: 'lowpass', freq: [340, 88], Q: 1.1 }, {
      level: 0.46, delay: 0.19, dur: 1.38, attack: 0.045, tail: [0.36, 0.50],
    }),
    // Reverberant sub-bass boom decay / arena wall echo 2
    osc('sine', { points: [[0, 44], [0.55, 24], [1.25, 18]] }, {
      level: 0.36, delay: 0.22, dur: 1.32, attack: 0.05,
    }),
    noise('pink', { type: 'bandpass', freq: [220, 76], Q: 0.9 }, {
      level: 0.30, delay: 0.42, dur: 1.42, attack: 0.08, tail: [0.42, 0.56],
    }),
  ]),
  // --- 11. Payload Goal Cake Smash (Juicy Cream Splat + Celebratory Chime) ---
  cakeSmash: cue(2, 0.46, 0.250, 1.35, [
    // Deep punchy cart-into-cake thud
    osc('sine', { points: [[0, 125], [0.05, 48], [0.28, 28]] }, { level: 0.95, dur: 0.32, attack: 0.002 }),
    // Wet creamy splat burst
    noise('pink', { type: 'bandpass', freq: { points: [[0, 1600], [0.06, 680], [0.22, 260]] }, Q: 1.4 }, {
      level: 0.85, dur: 0.28, attack: 0.002,
    }),
    // Festive celebratory major arpeggio sparkle
    osc('triangle', 523.25, { level: 0.46, delay: 0.06, dur: 0.38, attack: 0.006 }),
    osc('triangle', 659.25, { level: 0.48, delay: 0.14, dur: 0.42, attack: 0.006 }),
    osc('triangle', 783.99, { level: 0.52, delay: 0.22, dur: 0.55, attack: 0.006 }),
    osc('sine', 1046.50, { level: 0.50, delay: 0.30, dur: 0.85, attack: 0.01, fm: { ratio: 2.0, index: 35, indexEnd: 2 } }),
  ]),
};

function scheduleFreq(param, spec, start, end, scale = 1) {
  if (typeof spec === 'number') {
    param.setValueAtTime(safeHz(spec * scale), start);
    return;
  }
  if (Array.isArray(spec)) {
    param.setValueAtTime(safeHz(spec[0] * scale), start);
    param.exponentialRampToValueAtTime(safeHz(spec[1] * scale), end);
    return;
  }
  const points = spec.points;
  param.setValueAtTime(safeHz(points[0][1] * scale), start + points[0][0]);
  for (let i = 1; i < points.length; i++) {
    const t = Math.max(start + points[i - 1][0] + 0.001, start + points[i][0]);
    const hz = safeHz(points[i][1] * scale);
    if (spec.mode === 'lin') param.linearRampToValueAtTime(hz, t);
    else param.exponentialRampToValueAtTime(hz, t);
  }
}

function scheduleEnvelope(param, layer, start, end, sustain) {
  const attack = layer.attack ?? (sustain ? 0.065 : 0.006);
  const peakTime = sustain ? start + attack : Math.min(start + attack, end - 0.003);
  param.setValueAtTime(0.0001, start);
  param.linearRampToValueAtTime(safeGain(layer.level), peakTime);
  if (sustain) return;
  let cursor = peakTime;
  if (layer.hold > 0) {
    cursor = Math.min(peakTime + layer.hold, end - 0.004);
    param.linearRampToValueAtTime(safeGain(layer.level), cursor);
  }
  if (layer.tail) {
    const [midOffset, midLevel] = layer.tail;
    const midTime = clamp(start + midOffset, cursor + 0.002, end - 0.003);
    param.exponentialRampToValueAtTime(safeGain(midLevel), midTime);
  }
  param.exponentialRampToValueAtTime(0.0001, end);
}

function createFilterNode(ctx, spec, start, end) {
  const filter = ctx.createBiquadFilter();
  filter.type = spec.type || 'lowpass';
  if (spec.Q != null) filter.Q.value = spec.Q;
  if (spec.gain != null) filter.gain.value = spec.gain;
  scheduleFreq(filter.frequency, spec.freq, start, end);
  return filter;
}

function makeNoiseBuffers(ctx) {
  const whiteLen = Math.ceil(ctx.sampleRate * 0.6);
  const white = ctx.createBuffer(1, whiteLen, ctx.sampleRate);
  const wData = white.getChannelData(0);
  for (let i = 0; i < whiteLen; i++) wData[i] = Math.random() * 2 - 1;

  // Paul Kellet pink noise approximation for warm, non-fatiguing plasma/air/impact textures.
  const pinkLen = Math.ceil(ctx.sampleRate * 0.8);
  const pink = ctx.createBuffer(1, pinkLen, ctx.sampleRate);
  const pData = pink.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < pinkLen; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.96900 * b2 + w * 0.1538520;
    b3 = 0.86650 * b3 + w * 0.3104856;
    b4 = 0.55000 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.0168980;
    pData[i] = clamp((b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.16, -1, 1);
    b6 = w * 0.115926;
  }
  return { white, pink };
}

// Soft knee above 0.50. Inputs at or beyond full scale map to about 0.83.
function limiterCurve() {
  return Float32Array.from({ length: 1025 }, (_, i) => {
    const x = i / 512 - 1;
    const excess = Math.max(0, Math.abs(x) - 0.5);
    return Math.sign(x) * (Math.min(Math.abs(x), 0.5) + 0.38 * Math.tanh(excess / 0.38));
  });
}

export class StageAudio {
  constructor() {
    this.context = null;
    this.unavailable = false;
    this.resuming = null;
    this.muted = false;
    this.volume = DEFAULT_VOLUME;
    this.voices = new Set();
    this.loops = new Map();
    this.lastCue = new Map();
    this.offlineTime = null;
    this._liveBackup = null;
  }

  // Called directly from a user gesture. A rejected resume can be retried on the next gesture.
  unlock() {
    if (this.unavailable || this.resuming) return;
    if (!this.context) {
      const AudioContext = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AudioContext) {
        this.unavailable = true;
        return;
      }
      try {
        this.context = new AudioContext();
        const ctx = this.context;
        this.mix = ctx.createGain();
        // Gentle high-shelf softening keeps synthesized transients pleasant and fatigue-free.
        const tone = ctx.createBiquadFilter();
        tone.type = 'highshelf';
        tone.frequency.value = 4400;
        tone.gain.value = -2.5;
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -16;
        compressor.knee.value = 18;
        compressor.ratio.value = 4;
        compressor.attack.value = 0.004;
        compressor.release.value = 0.14;
        const limiter = ctx.createWaveShaper();
        limiter.curve = limiterCurve();
        limiter.oversample = '2x';
        this.master = ctx.createGain();
        this.master.gain.value = this.outputLevel();
        this.mix.connect(tone);
        tone.connect(compressor);
        compressor.connect(limiter);
        limiter.connect(this.master);
        this.master.connect(ctx.destination);
        this.buffers = makeNoiseBuffers(ctx);
      } catch {
        this.unavailable = true;
        this.context?.close?.().catch(() => {});
        this.context = null;
        return;
      }
    }
    if (this.context.state !== 'running') {
      try {
        this.resuming = this.context.resume().catch(() => {}).finally(() => { this.resuming = null; });
      } catch {
        // Some browsers expose a context even when no output device is usable.
      }
    }
  }

  get ready() {
    if (this.offlineTime != null) return Boolean(this.context) && !this.muted && this.volume > 0;
    return this.context?.state === 'running' && !this.muted && this.volume > 0;
  }

  outputLevel() {
    return this.muted ? 0 : this.volume * 0.85;
  }

  updateMaster() {
    if (this.master && this.context) {
      this.master.gain.setTargetAtTime(this.outputLevel(), this.context.currentTime, 0.012);
    }
    if (!this.outputLevel()) this.flush();
  }

  setVolume(value) {
    this.volume = clamp(value, 0, 1);
    this.updateMaster();
  }

  setMuted(muted) {
    this.muted = muted;
    this.updateMaster();
  }

  play(name, listener, source, loopKey = null) {
    if (!this.ready) return false;
    const sound = SOUNDS[name];
    if (!sound) return false;
    const spatial = spatialMix(listener, source);
    const ctx = this.context;
    const now = this.offlineTime != null ? this.offlineTime : ctx.currentTime;
    if (this.offlineTime != null) {
      for (const v of this.voices) {
        if (!v.stopping && v.endAt != null && v.endAt <= now) {
          this.voices.delete(v);
          if (this.loops.get(v.loopKey) === v) this.loops.delete(v.loopKey);
        }
      }
    }
    if (spatial.gain < 0.002 || this.voices.size >= VOICE_LIMIT[sound.priority] ||
        now - (this.lastCue.get(name) ?? -Infinity) < sound.cooldown) return false;

    const output = ctx.createGain();
    const release = ctx.createGain();
    const panner = ctx.createStereoPanner?.();
    output.gain.value = sound.gain * spatial.gain;
    output.connect(release);
    if (panner) {
      panner.pan.value = spatial.pan;
      release.connect(panner);
      panner.connect(this.mix);
    } else {
      release.connect(this.mix);
    }
    const voice = { name, output, release, panner, sources: [], loopKey, stopping: false, endAt: sound.sustain ? Infinity : now + sound.duration };
    this.voices.add(voice);
    if (loopKey != null) this.loops.set(loopKey, voice);
    this.lastCue.set(name, now);

    let remaining = 0;
    const trackSource = (sourceNode, startAt, stopAt, cleanupNodes) => {
      remaining++;
      voice.sources.push({ node: sourceNode, end: stopAt });
      sourceNode.onended = () => {
        sourceNode.disconnect();
        for (const extra of cleanupNodes) extra.disconnect();
        if (--remaining === 0) {
          output.disconnect();
          release.disconnect();
          panner?.disconnect();
          this.voices.delete(voice);
          if (this.loops.get(loopKey) === voice) this.loops.delete(loopKey);
        }
      };
      sourceNode.start(startAt);
      if (Number.isFinite(stopAt)) sourceNode.stop(stopAt);
    };

    for (const layer of sound.layers) {
      const start = now + layer.delay;
      const layerEnd = Math.max(start + 0.008, layer.dur != null ? start + layer.dur : now + sound.duration);
      const stopAt = sound.sustain ? Infinity : layerEnd;
      const envelope = ctx.createGain();
      const cleanup = [envelope];
      let node;
      let primaryFilter = null;

      if (layer.kind === 'noise') {
        node = ctx.createBufferSource();
        node.buffer = layer.color === 'pink' ? this.buffers.pink : this.buffers.white;
        if (sound.sustain || layerEnd - start > 0.55) node.loop = true;
        primaryFilter = createFilterNode(ctx, layer.filter, start, layerEnd);
        cleanup.push(primaryFilter);
        node.connect(primaryFilter);
        if (layer.filter2) {
          const second = createFilterNode(ctx, layer.filter2, start, layerEnd);
          cleanup.push(second);
          primaryFilter.connect(second);
          second.connect(envelope);
        } else {
          primaryFilter.connect(envelope);
        }
      } else {
        node = ctx.createOscillator();
        node.type = layer.wave;
        scheduleFreq(node.frequency, layer.freq, start, layerEnd);
        if (layer.filter) {
          primaryFilter = createFilterNode(ctx, layer.filter, start, layerEnd);
          cleanup.push(primaryFilter);
          node.connect(primaryFilter);
          primaryFilter.connect(envelope);
        } else {
          node.connect(envelope);
        }
        if (layer.fm) {
          const mod = ctx.createOscillator();
          const modGain = ctx.createGain();
          mod.type = layer.fm.wave || 'sine';
          if (layer.fm.freq != null) scheduleFreq(mod.frequency, layer.fm.freq, start, layerEnd);
          else scheduleFreq(mod.frequency, layer.freq, start, layerEnd, layer.fm.ratio || 2);
          modGain.gain.setValueAtTime(safeGain(layer.fm.index), start);
          if (layer.fm.indexEnd != null) {
            modGain.gain.exponentialRampToValueAtTime(safeGain(layer.fm.indexEnd), layerEnd);
          }
          mod.connect(modGain);
          modGain.connect(node.frequency);
          trackSource(mod, start, stopAt, [modGain]);
        }
      }

      envelope.connect(output);
      scheduleEnvelope(envelope.gain, layer, start, layerEnd, sound.sustain);

      if (layer.lfo) {
        const lfo = ctx.createOscillator();
        const lfoGain = ctx.createGain();
        lfo.type = layer.lfo.wave || 'sine';
        lfo.frequency.setValueAtTime(layer.lfo.rate, start);
        const target = layer.lfo.target === 'filter' && primaryFilter
          ? primaryFilter.frequency
          : layer.lfo.target === 'freq' && node.frequency
            ? node.frequency
            : envelope.gain;
        const depth = target === envelope.gain ? layer.level * layer.lfo.depth : layer.lfo.depth;
        lfoGain.gain.setValueAtTime(depth, start);
        lfo.connect(lfoGain);
        lfoGain.connect(target);
        trackSource(lfo, start, stopAt, [lfoGain]);
      }

      trackSource(node, start, stopAt, cleanup);
    }
    return true;
  }

  stop(voice) {
    if (voice.stopping) return;
    voice.stopping = true;
    if (this.offlineTime != null) {
      this.voices.delete(voice);
    }
    if (this.loops.get(voice.loopKey) === voice) this.loops.delete(voice.loopKey);
    const now = this.offlineTime != null ? this.offlineTime : this.context.currentTime;
    voice.release.gain.setValueAtTime(1, now);
    voice.release.gain.linearRampToValueAtTime(0, now + RELEASE);
    for (const { node, end } of voice.sources) {
      // stop() replaces the scheduled stop time, so leave earlier endings intact.
      if (end > now + RELEASE) node.stop(now + RELEASE);
    }
  }

  updateLoops(wanted, listener) {
    for (const [key, voice] of this.loops) {
      if (voice.name !== wanted.get(key)?.name) this.stop(voice);
    }
    if (!this.ready) return;
    const now = this.offlineTime != null ? this.offlineTime : this.context.currentTime;
    for (const [key, { name, source }] of wanted) {
      const voice = this.loops.get(key);
      if (!voice) {
        this.play(name, listener, source, key);
        continue;
      }
      const spatial = spatialMix(listener, source);
      voice.output.gain.setTargetAtTime(SOUNDS[name].gain * spatial.gain, now, 0.025);
      voice.panner?.pan.setTargetAtTime(spatial.pan, now, 0.025);
    }
  }

  stopLoops() {
    for (const voice of this.loops.values()) this.stop(voice);
  }

  flush() {
    for (const voice of this.voices) this.stop(voice);
    this.lastCue.clear();
  }

  beginOffline(durationSec, sampleRate = 44100) {
    const OfflineCtx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
    if (!OfflineCtx) throw new Error('OfflineAudioContext unavailable');
    this._liveBackup = {
      context: this.context,
      mix: this.mix,
      master: this.master,
      buffers: this.buffers,
      voices: this.voices,
      loops: this.loops,
      lastCue: this.lastCue,
      unavailable: this.unavailable,
    };
    const totalSamples = Math.max(sampleRate, Math.ceil((durationSec + 0.5) * sampleRate));
    const ctx = new OfflineCtx(2, totalSamples, sampleRate);
    this.context = ctx;
    this.unavailable = false;
    this.voices = new Set();
    this.loops = new Map();
    this.lastCue = new Map();
    this.offlineTime = 0;

    this.mix = ctx.createGain();
    const tone = ctx.createBiquadFilter();
    tone.type = 'highshelf';
    tone.frequency.value = 4400;
    tone.gain.value = -2.5;
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -16;
    compressor.knee.value = 18;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.14;
    const limiter = ctx.createWaveShaper();
    limiter.curve = limiterCurve();
    limiter.oversample = '2x';
    this.master = ctx.createGain();
    this.master.gain.value = this.outputLevel();
    this.mix.connect(tone);
    tone.connect(compressor);
    compressor.connect(limiter);
    limiter.connect(this.master);
    this.master.connect(ctx.destination);
    this.buffers = makeNoiseBuffers(ctx);
  }

  async finishOfflineWav(binary = false) {
    const ctx = this.context;
    this.flush();
    const rendered = await ctx.startRendering();
    // Restore live context state
    if (this._liveBackup) {
      Object.assign(this, this._liveBackup);
      this._liveBackup = null;
    }
    this.offlineTime = null;

    // Encode AudioBuffer -> 16-bit PCM WAV base64
    const numCh = rendered.numberOfChannels;
    const len = rendered.length;
    const sr = rendered.sampleRate;
    const bytesPerSample = 2;
    const dataSize = len * numCh * bytesPerSample;
    const buf = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buf);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, numCh, true);
    view.setUint32(24, sr, true);
    view.setUint32(28, sr * numCh * bytesPerSample, true);
    view.setUint16(32, numCh * bytesPerSample, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, dataSize, true);

    const ch0 = rendered.getChannelData(0);
    const ch1 = numCh > 1 ? rendered.getChannelData(1) : ch0;
    let offset = 44;
    for (let i = 0; i < len; i++) {
      const s0 = Math.max(-1, Math.min(1, ch0[i]));
      const s1 = Math.max(-1, Math.min(1, ch1[i]));
      view.setInt16(offset, s0 < 0 ? s0 * 0x8000 : s0 * 0x7fff, true);
      offset += 2;
      if (numCh > 1) {
        view.setInt16(offset, s1 < 0 ? s1 * 0x8000 : s1 * 0x7fff, true);
        offset += 2;
      }
    }
    if (binary) return new Int16Array(buf, 44);
    const u8 = new Uint8Array(buf);
    const parts = [];
    const chunk = 0x8000;
    for (let i = 0; i < u8.length; i += chunk) {
      parts.push(String.fromCharCode.apply(null, u8.subarray(i, i + chunk)));
    }
    return btoa(parts.join(''));
  }
}
