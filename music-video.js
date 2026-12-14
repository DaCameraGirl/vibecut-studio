/* VibeCut Studio: music video mode.

   Turns the video clips in the source bin into a beat-cut music video with an
   original song. The song is composed here from the project's tempo, key and
   the five sequencer rows (Kick, Snare, Hat, Bass, Vox), and the Mix panel
   faders set its balance, so editing either one changes what you hear.
   Picture and sound share one arrangement, which is why every cut, flash,
   camera move and lyric lands on the beat.

   Everything runs in the browser: the song is rendered with an
   OfflineAudioContext, then played into a MediaRecorder together with a canvas
   that draws the edit frame by frame. */
(() => {
  const NOTE = { C: 48, D: 50, E: 52, F: 53, G: 55, A: 57, B: 59 };
  const SCALES = { minor: [0, 2, 3, 5, 7, 8, 10], major: [0, 2, 4, 5, 7, 9, 11], dorian: [0, 2, 3, 5, 7, 9, 10] };
  const DEFAULT_BRAND = { base: "#111416", primary: "#0fb9b1", accent: "#ff4f8b" };

  // Bars of the arrangement. The picture and the song both read this table.
  const SECTIONS = [
    { name: "Intro", from: 0, to: 2 },
    { name: "Build", from: 2, to: 4 },
    { name: "Hook", from: 4, to: 12 },
    { name: "Break", from: 12, to: 14 },
    { name: "Final hook", from: 14, to: 19 },
    { name: "Ending", from: 19, to: 20 }
  ];
  const S = Object.fromEntries(SECTIONS.map((s) => [s.name, s]));
  const END_BAR = S.Ending.from;
  const TAIL = 1.8;

  // The hook: two-bar phrases as [16th step, scale degree, length in 16ths].
  const HOOK_A = [[0, 4, 3], [3, 4, 1], [4, 5, 2], [6, 4, 2], [8, 2, 4], [12, 0, 2], [14, 2, 2],
    [16, 4, 3], [19, 4, 1], [20, 5, 2], [22, 7, 4], [26, 6, 2], [28, 4, 4]];
  const HOOK_B = [[0, 4, 3], [3, 4, 1], [4, 5, 2], [6, 4, 2], [8, 2, 4], [12, 0, 2], [14, 2, 2],
    [16, 4, 3], [19, 4, 1], [20, 5, 2], [22, 7, 2], [24, 9, 2], [26, 7, 2], [28, 6, 4]];
  const VOWELS = { ah: [800, 1150, 2900], oh: [450, 800, 2830], oo: [325, 700, 2530] };

  const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const rng = (seed) => () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  function keyInfo(key) {
    const [note = "A", mode = "minor"] = String(key || "A minor").split(" ");
    return { root: NOTE[note[0]] ?? 57, scale: SCALES[mode] || SCALES.minor, major: mode === "major" };
  }

  function degree(info, d, octave = 0) {
    const n = info.scale.length;
    const o = Math.floor(d / n);
    return info.root + info.scale[((d % n) + n) % n] + 12 * (o + octave);
  }

  function timing(bpm) {
    const beat = 60 / (Number(bpm) || 100);
    return { beat, bar: beat * 4, step: beat / 4, duration: END_BAR * beat * 4 + TAIL };
  }

  const sectionAt = (bar) => SECTIONS.find((s) => bar >= s.from && bar < s.to) || S.Ending;
  const pattern = (st, name) => (st.channels.find((c) => c.name === name) || { steps: [] }).steps;

  // Mix panel faders become bus gains. Defaults (Voice 76, Beat 62, SFX 45, Master 82) give unity.
  function mixGains(st) {
    const mixer = st.mixer || [];
    const solo = mixer.some((c) => c.solo && c.name !== "Master");
    const get = (name, unity) => {
      const c = mixer.find((m) => m.name === name);
      if (!c) return { gain: 1, pan: 0 };
      const off = c.muted || (solo && name !== "Master" && !c.solo);
      return { gain: off ? 0 : Math.pow(c.volume / unity, 1.4), pan: Math.max(-1, Math.min(1, (c.pan || 0) / 50)) };
    };
    return { voice: get("Voice", 76), beat: get("Beat", 62), sfx: get("SFX", 45), master: get("Master", 82) };
  }

  /* ---------- the song ---------- */

  async function buildSong(st, opts = {}) {
    const T = timing(st.bpm);
    const info = keyInfo(st.key);
    const sr = 44100;
    const ctx = new OfflineAudioContext(2, Math.ceil(T.duration * sr), sr);
    const rnd = rng(2026);
    const swing = (Number(opts.swing ?? 18) / 100) * 0.3;
    const duck = 0.2 + (Number(opts.sidechain ?? 55) / 100) * 0.5;
    const mix = mixGains(st);

    const noise = ctx.createBuffer(1, sr * 2, sr);
    const nd = noise.getChannelData(0);
    for (let i = 0; i < nd.length; i += 1) nd[i] = rnd() * 2 - 1;
    const ir = ctx.createBuffer(2, Math.floor(sr * 2.6), sr);
    for (let c = 0; c < 2; c += 1) {
      const d = ir.getChannelData(c);
      for (let i = 0; i < d.length; i += 1) d[i] = (rnd() * 2 - 1) * Math.pow(1 - i / d.length, 3);
    }

    const gainNode = (v = 1) => { const g = ctx.createGain(); g.gain.value = v; return g; };
    const bus = (m, v = 1) => {
      const g = gainNode(v * m.gain); const p = ctx.createStereoPanner(); p.pan.value = m.pan;
      g.connect(p); return { in: g, out: p };
    };
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.2; comp.knee.value = 6;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2; limiter.ratio.value = 20; limiter.attack.value = 0.001; limiter.release.value = 0.08;
    const master = bus(mix.master, 0.72);
    master.out.connect(comp).connect(limiter).connect(ctx.destination);
    const beat = bus(mix.beat); beat.out.connect(master.in);
    const drums = gainNode(1); drums.connect(beat.in);
    const music = gainNode(1); music.connect(beat.in);
    const vox = bus(mix.voice, 1.1); vox.out.connect(master.in);
    const fx = bus(mix.sfx); fx.out.connect(master.in);
    const verb = ctx.createConvolver(); verb.buffer = ir;
    const verbSend = gainNode(1); const verbOut = gainNode(0.32);
    verbSend.connect(verb).connect(verbOut).connect(master.in);
    const delay = ctx.createDelay(1); delay.delayTime.value = T.beat * 0.75;
    const fb = gainNode(0.32); const dlp = ctx.createBiquadFilter(); dlp.type = "lowpass"; dlp.frequency.value = 3000;
    const delayIn = gainNode(1); const delayOut = gainNode(0.26);
    delayIn.connect(delay); delay.connect(dlp).connect(fb).connect(delay); delay.connect(delayOut).connect(master.in);
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i += 1) { const x = i / 511.5 - 1; curve[i] = Math.tanh(2.4 * x); }
    shaper.curve = curve;
    const sub = gainNode(0.9); sub.connect(shaper).connect(drums);

    const kicks = [];
    const env = (g, t, a, peak, d) => {
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + a);
      g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
    };
    const osc = (type, freq, t, stop, detune = 0) => {
      const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t); o.detune.value = detune;
      o.start(t); o.stop(stop); return o;
    };
    const noiseHit = (t, dur, v, type, freq, dest, q = 0.7) => {
      const s = ctx.createBufferSource(); s.buffer = noise;
      const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
      const g = ctx.createGain(); env(g, t, 0.001, v, dur);
      s.connect(f).connect(g).connect(dest); s.start(t, rnd() * 1.5); s.stop(t + dur + 0.05);
    };

    const kick = (t, v = 1) => {
      const o = osc("sine", 140, t, t + 0.45); o.frequency.exponentialRampToValueAtTime(48, t + 0.09);
      const g = ctx.createGain(); env(g, t, 0.002, 0.95 * v, 0.3); o.connect(g).connect(drums);
      noiseHit(t, 0.014, 0.3 * v, "highpass", 3000, drums);
      kicks.push(t);
    };
    const snare = (t, v = 1) => {
      [0, 0.012, 0.024].forEach((o, i) => noiseHit(t + o, i < 2 ? 0.03 : 0.22, 0.45 * v, "bandpass", 1800, drums, 0.9));
      noiseHit(t, 0.16, 0.3 * v, "highpass", 1200, drums);
      noiseHit(t + 0.02, 0.35, 0.18 * v, "bandpass", 1800, verbSend, 0.9);
      const b = osc("triangle", 200, t, t + 0.14); b.frequency.exponentialRampToValueAtTime(150, t + 0.1);
      const g = ctx.createGain(); env(g, t, 0.001, 0.28 * v, 0.1); b.connect(g).connect(drums);
    };
    const hat = (t, v = 1, open = false) => noiseHit(t, open ? 0.24 : 0.04, (open ? 0.18 : 0.14) * v, "highpass", 7800, drums, 0.5);
    const roll = (t0, beats, div, v0 = 0.4, v1 = 1, hit = hat) => {
      const n = Math.round(beats * div);
      for (let i = 0; i < n; i += 1) hit(t0 + (i * T.beat) / div, v0 + ((v1 - v0) * i) / n);
    };
    const eight = (t, midi, dur, v = 1, glideFrom = 0) => {
      const o = osc("sine", mtof(midi + 12), t, t + dur + 0.1);
      o.frequency.exponentialRampToValueAtTime(mtof(glideFrom || midi), t + 0.045);
      if (glideFrom) o.frequency.exponentialRampToValueAtTime(mtof(midi), t + 0.3);
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.75 * v, t + 0.004);
      g.gain.setValueAtTime(0.75 * v, t + dur * 0.6); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(sub);
    };
    const stab = (t, notes, dur, v = 1, cutoff = 3200) => {
      const f = ctx.createBiquadFilter(); f.type = "lowpass"; f.Q.value = 1.5;
      f.frequency.setValueAtTime(cutoff, t); f.frequency.exponentialRampToValueAtTime(700, t + dur + 0.1);
      const g = ctx.createGain(); env(g, t, 0.003, 0.05 * v, dur);
      notes.forEach((m) => [-10, 0, 10].forEach((det) => osc("sawtooth", mtof(m), t, t + dur + 0.1, det).connect(f)));
      f.connect(g); g.connect(music); const s = gainNode(0.5); g.connect(s).connect(verbSend);
    };
    const pad = (t, notes, dur, from, to, v = 1) => {
      const f = ctx.createBiquadFilter(); f.type = "lowpass";
      f.frequency.setValueAtTime(from, t); f.frequency.linearRampToValueAtTime(to, t + dur);
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.04 * v, t + Math.min(0.6, dur / 3)); g.gain.setValueAtTime(0.04 * v, t + dur - 0.05);
      g.gain.linearRampToValueAtTime(0.0001, t + dur + 0.4);
      notes.forEach((m) => [-8, 8].forEach((det) => osc("sawtooth", mtof(m), t, t + dur + 0.45, det).connect(f)));
      f.connect(g); g.connect(music); const s = gainNode(0.7); g.connect(s).connect(verbSend);
    };
    const lead = (t, midi, dur, v = 1) => {
      const f = ctx.createBiquadFilter(); f.type = "lowpass"; f.Q.value = 3;
      f.frequency.setValueAtTime(4400, t); f.frequency.exponentialRampToValueAtTime(1600, t + dur);
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.07 * v, t + 0.006); g.gain.setValueAtTime(0.06 * v, t + dur * 0.7);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.08);
      osc("square", mtof(midi), t, t + dur + 0.1).connect(f);
      osc("sawtooth", mtof(midi), t, t + dur + 0.1, 7).connect(f);
      f.connect(g); g.connect(music); g.connect(delayIn); const s = gainNode(0.3); g.connect(s).connect(verbSend);
    };
    // a sung "ah / oh / oo" made from a buzzy source shaped by three vowel formants
    const voice = (t, midi, dur, vowel = "ah", v = 1, scoop = 0) => {
      const src = osc("sawtooth", mtof(midi - scoop), t, t + dur + 0.25);
      if (scoop) src.frequency.exponentialRampToValueAtTime(mtof(midi), t + 0.06);
      const src2 = osc("sawtooth", mtof(midi), t, t + dur + 0.25, 9);
      const vib = osc("sine", 5.4, t, t + dur + 0.25); const vg = gainNode(0);
      vg.gain.setValueAtTime(0, t); vg.gain.linearRampToValueAtTime(18, t + Math.min(0.35, dur));
      vib.connect(vg); vg.connect(src.detune); vg.connect(src2.detune);
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.11 * v, t + 0.035); g.gain.setValueAtTime(0.1 * v, t + dur);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.18);
      VOWELS[vowel].forEach((f0, i) => {
        const f = ctx.createBiquadFilter(); f.type = "bandpass"; f.frequency.value = f0; f.Q.value = 9 - i * 2;
        const fg = gainNode([1.1, 0.55, 0.28][i]);
        src.connect(f); src2.connect(f); f.connect(fg).connect(g);
      });
      g.connect(vox.in); g.connect(delayIn); const s = gainNode(0.45); g.connect(s).connect(verbSend);
    };
    const riser = (t0, t1, v = 1) => {
      const s = ctx.createBufferSource(); s.buffer = noise; s.loop = true;
      const f = ctx.createBiquadFilter(); f.type = "bandpass"; f.Q.value = 1.6;
      f.frequency.setValueAtTime(300, t0); f.frequency.exponentialRampToValueAtTime(9000, t1);
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.34 * v, t1 - 0.03); g.gain.linearRampToValueAtTime(0.0001, t1);
      s.connect(f).connect(g).connect(fx.in); s.start(t0); s.stop(t1 + 0.05);
      const o = osc("sawtooth", 110, t0, t1 + 0.05); o.frequency.exponentialRampToValueAtTime(880, t1);
      const og = ctx.createGain(); og.gain.setValueAtTime(0.0001, t0); og.gain.exponentialRampToValueAtTime(0.03 * v, t1 - 0.03);
      og.gain.linearRampToValueAtTime(0.0001, t1); o.connect(og).connect(verbSend);
    };
    const impact = (t, v = 1) => {
      const o = osc("sine", 90, t, t + 1.8); o.frequency.exponentialRampToValueAtTime(30, t + 1.0);
      const g = ctx.createGain(); env(g, t, 0.003, 0.9 * v, 1.5); o.connect(g).connect(fx.in);
      noiseHit(t, 1.9, 0.3 * v, "highpass", 3500, fx.in);
      noiseHit(t, 2.4, 0.26 * v, "highpass", 2500, verbSend);
    };

    const prog = info.major ? [0, 4, 5, 3] : [0, 5, 2, 6];
    const K = pattern(st, "Kick"), SN = pattern(st, "Snare"), H = pattern(st, "Hat"), B = pattern(st, "Bass"), V = pattern(st, "Vox");
    const chordAt = (b) => {
      const deg = prog[b % 4];
      return {
        high: [deg, deg + 2, deg + 4].map((d) => degree(info, d, 1)),
        low: [deg, deg + 2, deg + 4].map((d) => degree(info, d, 0)),
        bass: degree(info, deg, -2)
      };
    };
    const groove = (t0, ch, o = {}) => {
      const stop = o.stop ?? 16;
      for (let s = 0; s < stop; s += 1) {
        const t = t0 + s * T.step + (s % 2 ? swing * T.step : 0);
        if (K[s]) kick(t);
        if (SN[s]) snare(t);
        if (H[s] && !(o.rollLast && s >= 12)) hat(t, s % 4 === 0 ? 1 : 0.65, o.open && s % 8 === 6);
        if (B[s]) eight(t, ch.bass, T.step * (B[s + 1] ? 1.6 : 3.4));
        if (V[s]) voice(t, ch.high[2], T.step * 1.2, s % 8 < 4 ? "ah" : "oh", 0.6, 2);
        if (s === 0 || s === 6 || s === 10) stab(t, ch.high, T.step * 1.6, 0.85);
      }
      if (o.rollLast) roll(t0 + 3 * T.beat, 1, 8, 0.3, 0.9);
    };
    const hook = (barInPhrase, t0, sung, stop = 16, v = 1) => {
      const phrase = Math.floor(barInPhrase / 2) % 2 ? HOOK_B : HOOK_A;
      const off = (barInPhrase % 2) * 16;
      phrase.forEach(([s, d, len]) => {
        if (s < off || s >= off + stop) return;
        const t = t0 + (s - off) * T.step;
        const m = degree(info, d, 1);
        lead(t, m, len * T.step * 0.92, v * (sung ? 0.7 : 1));
        if (sung) voice(t, m, len * T.step * 0.95, len > 2 ? "oh" : "ah", v, 1);
      });
    };

    for (let b = 0; b < END_BAR; b += 1) {
      const t0 = b * T.bar;
      const sec = sectionAt(b).name;
      const ch = chordAt(b);
      if (sec === "Intro") {
        pad(t0, ch.low, T.bar, 420 + b * 700, 420 + (b + 1) * 700);
        voice(t0 + T.beat * 2, ch.high[2], T.beat * 1.8, "oo", 0.5);
        if (b === 1) { roll(t0, 4, 2, 0.25, 0.6); eight(t0, ch.bass, T.bar * 0.8, 0.7); }
      } else if (sec === "Build") {
        const k = b - S.Build.from;
        pad(t0, ch.low, T.bar, 1800 + k * 1200, 3000 + k * 1200);
        for (let q = 0; q < 4; q += 1) if (k === 0 || q < 3) kick(t0 + q * T.beat, 0.8);
        eight(t0, ch.bass, T.beat * 1.6, 0.8);
        hook(k, t0, false, k === 1 ? 12 : 16, 0.6);
        if (k === 0) { roll(t0, 4, 2, 0.4, 0.7, snare); riser(t0, t0 + 2 * T.bar - T.step * 2); }
        else { roll(t0, 2, 4, 0.5, 0.8, snare); roll(t0 + 2 * T.beat, 1.5, 8, 0.7, 1, snare); }
      } else if (sec === "Hook" || sec === "Final hook") {
        const final = sec === "Final hook";
        const k = b - S[sec].from;
        const last = b === END_BAR - 1;
        if (k === 0) impact(t0);
        groove(t0, ch, { stop: last ? 14 : 16, open: final, rollLast: !last && k % 2 === 1 });
        if (final) pad(t0, ch.low, T.bar, 2000, 2600, 0.8);
        hook(k, t0, final || k >= 4, last ? 14 : 16);
      } else if (sec === "Break") {
        const k = b - S.Break.from;
        pad(t0, ch.low, T.bar, 900 + k * 1500, 2000 + k * 1500, 1.1);
        eight(t0, ch.bass, T.bar * 0.9, 0.8, k ? ch.bass + 5 : 0);
        hook(k, t0, true, 16, 0.9);
        snare(t0 + T.beat * 2, 0.8);
        if (k === 1) { roll(t0, 4, 4, 0.3, 1, snare); riser(t0, t0 + T.bar); }
      }
    }
    const end = END_BAR * T.bar;
    const home = chordAt(0);
    impact(end, 1.1);
    stab(end, home.high, 1.5, 1.3, 4200);
    home.high.forEach((m, i) => voice(end, m, 1.1, "ah", 0.55 - i * 0.1));
    eight(end, home.bass, 1.5, 1);

    // sidechain: the score ducks under every kick
    kicks.sort((a, b) => a - b).forEach((t) => {
      music.gain.setValueAtTime(1 - duck, t);
      music.gain.linearRampToValueAtTime(1, t + T.beat * 0.5);
    });

    return ctx.startRendering();
  }

  /* ---------- the edit ---------- */

  const MOVES = ["push", "pull", "panL", "panR", "tilt", "orbit"];

  function planCuts(st, T, clips) {
    const rnd = rng(140);
    const n = clips.length;
    const cuts = [];
    let last = -1;
    let k = 0;
    const pickAsset = () => {
      let a = Math.floor(rnd() * n);
      for (let i = 0; i < n && n > 1 && a === last; i += 1) a = (a + 1) % n;
      last = a;
      return a;
    };
    const other = (avoid) => { let p = Math.floor(rnd() * n); if (n > 1 && p === avoid) p = (p + 1) % n; return p; };
    const add = (layer, t, end, fx = {}, asset = null, rate = 1) => {
      const a = asset ?? pickAsset();
      const len = (end - t) * rate;
      const room = Math.max(0, clips[a].duration - len - 0.4);
      cuts.push({ layer, t, end, asset: a, inPoint: 0.2 + rnd() * room, fx: { move: MOVES[k++ % MOVES.length], ...fx }, rate });
    };
    const B = (bar, beat = 0) => bar * T.bar + beat * T.beat;

    add("main", B(0), B(1), { move: "push" });
    add("main", B(1), B(2), { move: "panR", dissolve: true });
    for (let q = 0; q < 4; q += 2) add("main", B(2, q), B(2, q + 2), { flash: 0.5 });
    for (let q = 0; q < 4; q += 1) add("main", B(3, q), B(3, q + 1), { flash: 0.35 + q * 0.15, whip: q % 2 === 1 });
    for (let b = S.Hook.from; b < S.Hook.to; b += 1) {
      const step = b - S.Hook.from >= 4 ? 1 : 2;
      for (let q = 0; q < 4; q += step) {
        add("main", B(b, q), B(b, q + step), { flash: q === 0 ? 0.9 : 0.3, punch: true, whip: q === 2 && b % 2 === 1, spin: q === 0 && b % 4 === 0 });
      }
    }
    const t1 = other(-1); add("split-top", B(12), B(13), {}, t1, 0.6);
    add("split-bottom", B(12), B(13), {}, other(t1), 0.6);
    const t2 = other(t1); add("split-top", B(13), B(14), { glitchEnd: true }, t2, 0.6);
    add("split-bottom", B(13), B(14), { glitchEnd: true }, other(t2), 0.6);
    for (let b = S["Final hook"].from; b < END_BAR; b += 1) {
      const step = b >= END_BAR - 2 ? 1 : 2;
      for (let q = 0; q < 4; q += step) {
        if (b === END_BAR - 1 && q >= 2) {
          add("main", B(b, 2), B(b, 2.5), { flash: 0.6, glitch: true });
          add("main", B(b, 2.5), B(b, 3.5), { flash: 0.6, glitch: true, spin: true });
          break;
        }
        add("main", B(b, q), B(b, q + step), { flash: q === 0 ? 1 : 0.4, punch: true, glitch: q === 3, spin: q === 0, whip: q === 2 });
      }
    }
    // second video layer: a picture-in-picture window riding over the hooks
    [[6, 8], [8, 10], [10, 12], [15, 17]].forEach(([a, b]) => {
      const under = cuts.find((c) => c.layer === "main" && c.t >= B(a));
      add("pip", B(a), B(b), {}, other(under ? under.asset : -1));
    });
    return cuts.sort((x, y) => x.t - y.t);
  }

  const toSeconds = (time) => {
    const [m, s] = String(time || "0:0").split(":").map(Number);
    return (m || 0) * 60 + (s || 0);
  };

  function timelineClips(st) {
    const T = timing(st.bpm);
    const videos = st.assets.filter((a) => a.type === "video");
    const names = videos.length ? videos.map((v) => v.name.replace(/\.[^.]+$/, "")) : ["clip"];
    const len = (s) => +(((s.to - s.from) * T.bar).toFixed(1));
    const bars = (a, b) => +(((b - a) * T.bar).toFixed(1));
    const cutsIn = { Intro: 2, Build: 6, Hook: 24, Break: 4, "Final hook": 13 };
    const colors = ["#0fb9b1", "#5ce0d7", "#ff4f8b", "#f8c945", "#78df86"];
    return {
      video: SECTIONS.map((s, i) => ({
        name: s.name === "Ending" ? "Title card" : `${s.name} · ${cutsIn[s.name]} cuts`,
        duration: s.name === "Ending" ? TAIL : len(s), color: colors[i % 5]
      })),
      overlay: [
        { name: "Gap", duration: bars(0, 6), color: "#2a3134" },
        { name: `PiP · ${names[1 % names.length]}`, duration: bars(6, 12), color: "#5ce0d7" },
        { name: "Split screen", duration: bars(12, 14), color: "#ff8bb0" },
        { name: "Gap", duration: bars(14, 15), color: "#2a3134" },
        { name: `PiP · ${names[2 % names.length]}`, duration: bars(15, 17), color: "#5ce0d7" }
      ],
      voice: [
        { name: "Hook vocal", duration: bars(0, 4), color: "#ff4f8b" },
        { name: "Chops + sung hook", duration: bars(4, 14), color: "#ff8bb0" },
        { name: "Sung hook", duration: bars(14, END_BAR), color: "#ff4f8b" }
      ],
      music: SECTIONS.map((s, i) => ({ name: s.name, duration: s.name === "Ending" ? TAIL : len(s), color: ["#f8c945", "#e3b13c", "#78df86", "#ff8bb0", "#78df86", "#f8c945"][i] })),
      captions: [
        ...(st.captions?.length && toSeconds(st.captions[0].time) > 0
          ? [{ name: "Gap", duration: toSeconds(st.captions[0].time), color: "#2a3134" }] : []),
        ...(st.captions || []).map((c, i, all) => {
          const t = toSeconds(c.time);
          const next = all[i + 1] ? toSeconds(all[i + 1].time) : T.duration;
          return { name: c.text, duration: Math.max(1, +(next - t).toFixed(1)), color: "#f7f7f2" };
        })
      ]
    };
  }

  function waitFor(el, ev) {
    return new Promise((res, rej) => {
      if (ev === "loadeddata" && el.readyState >= 2) return res();
      if (ev === "seeked" && !el.seeking) return res();
      el.addEventListener(ev, res, { once: true });
      el.addEventListener("error", rej, { once: true });
    });
  }

  const hexRgb = (hex) => {
    const h = String(hex || "#000000").replace("#", "");
    const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const rgba = (hex, a) => `rgba(${hexRgb(hex).join(",")},${a})`;

  async function render(st, opts = {}) {
    const T = timing(st.bpm);
    const W = opts.width || 720;
    const H = opts.height || 1280;
    const fps = opts.fps || 30;
    const brand = { ...DEFAULT_BRAND, ...(st.brandKit || {}) };
    const INK = "#f3f5f9";
    const sources = st.assets.filter((a) => a.type === "video" && a.url);
    if (!sources.length) throw new Error("Add at least one video clip to cut a music video");

    opts.onStatus?.("Composing the song");
    const song = await buildSong(st, opts);

    opts.onStatus?.("Loading clips");
    const pools = await Promise.all(sources.map(async (src) => {
      const els = [0, 1, 2].map(() => {
        const v = document.createElement("video");
        v.src = src.url; v.muted = true; v.playsInline = true; v.preload = "auto";
        return v;
      });
      await Promise.all(els.map((v) => waitFor(v, "loadeddata")));
      return els.map((v) => ({ v, busy: -1 }));
    }));
    const clips = pools.map((p) => ({ duration: p[0].v.duration || 10 }));
    const cuts = planCuts(st, T, clips);
    cuts.forEach((c) => {
      const slot = pools[c.asset].reduce((a, b) => (b.busy < a.busy ? b : a));
      c.prep = Math.max(0, slot.busy + 0.05);
      slot.busy = c.end;
      c.el = slot.v;
    });

    // lyrics start on the bar nearest their timecode
    const snap = (s) => Math.round(s / T.bar) * T.bar;
    const captions = (st.captions || []).map((c, i, all) => {
      const t = snap(toSeconds(c.time));
      const next = all[i + 1] ? snap(toSeconds(all[i + 1].time)) : END_BAR * T.bar;
      return { t, end: Math.min(next, t + 3 * T.bar) - T.beat * 0.25, words: String(c.text).toUpperCase().split(/\s+/) };
    }).filter((c) => c.end > c.t);

    const canvas = document.createElement("canvas");
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext("2d");
    const scratch = document.createElement("canvas");
    scratch.width = W; scratch.height = H;
    const sctx = scratch.getContext("2d");
    const grain = document.createElement("canvas");
    grain.width = grain.height = 192;
    const gctx = grain.getContext("2d");
    const gimg = gctx.createImageData(192, 192);
    const grnd = rng(7);
    for (let i = 0; i < gimg.data.length; i += 4) {
      const v = 128 + (grnd() - 0.5) * 255;
      gimg.data[i] = gimg.data[i + 1] = gimg.data[i + 2] = v; gimg.data[i + 3] = 255;
    }
    gctx.putImageData(gimg, 0, 0);
    const grainPattern = ctx.createPattern(grain, "repeat");

    const title = String(st.previewTitle || st.projectTitle || "VibeCut").toUpperCase();
    const slate = `${st.bpm} BPM · ${String(st.key).toUpperCase()}`;

    // title art is drawn once up front; glowing type redrawn every frame stalls the render on the hits
    const titleArt = (size, spacing, sub) => {
      const c = document.createElement("canvas");
      c.width = W; c.height = Math.round(H * 0.42);
      const tc = c.getContext("2d");
      const words = title.split(/\s+/);
      const lines = words.length > 1 ? [words.slice(0, Math.ceil(words.length / 2)).join(" "), words.slice(Math.ceil(words.length / 2)).join(" ")] : words;
      if ("letterSpacing" in tc) tc.letterSpacing = `${spacing}px`;
      tc.font = `900 ${size}px Arial`;
      const widest = Math.max(...lines.map((l) => tc.measureText(l).width));
      if (widest > W * 0.84) { size = Math.floor(size * (W * 0.84) / widest); tc.font = `900 ${size}px Arial`; }
      tc.textAlign = "center"; tc.textBaseline = "middle";
      const tg = tc.createLinearGradient(0, c.height * 0.3, 0, c.height * 0.7);
      tg.addColorStop(0, "#fff3d6"); tg.addColorStop(0.45, brand.accent); tg.addColorStop(0.75, "#b8934f"); tg.addColorStop(1, "#f3dfae");
      tc.fillStyle = tg; tc.shadowColor = rgba(brand.accent, 0.55); tc.shadowBlur = 36;
      lines.forEach((l, i) => tc.fillText(l, W / 2, c.height / 2 + (i - (lines.length - 1) / 2) * size * 1.04));
      if (sub) {
        tc.shadowBlur = 0;
        if ("letterSpacing" in tc) tc.letterSpacing = `${Math.round(W * 0.008)}px`;
        tc.font = `700 ${Math.round(W * 0.026)}px Arial`;
        tc.fillStyle = INK; tc.fillText(sub, W / 2, c.height / 2 + (lines.length / 2) * size * 1.04 + W * 0.06);
      }
      return c;
    };
    const introTitle = titleArt(Math.round(W * 0.14), Math.round(W * 0.012), "A VIBECUT STUDIO MUSIC VIDEO");
    const endTitle = titleArt(Math.round(W * 0.16), Math.round(W * 0.01), "");

    if (opts.monitor) {
      canvas.className = "mv-monitor";
      opts.monitor.appendChild(canvas);
    }

    const ac = new (window.AudioContext || window.webkitAudioContext)();
    const dest = ac.createMediaStreamDestination();
    const analyser = ac.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.72;
    const bins = new Uint8Array(analyser.frequencyBinCount);
    const wave = new Uint8Array(analyser.fftSize);
    const player = ac.createBufferSource();
    player.buffer = song;
    player.connect(analyser);
    analyser.connect(dest);
    if (opts.listen) analyser.connect(ac.destination);

    const stream = canvas.captureStream(fps);
    stream.addTrack(dest.stream.getAudioTracks()[0]);
    // VP8 first: VP9 encodes too slowly in real time and drops the tail when recording stops
    const mime = ["video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m));
    const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: opts.bitrate || 9000000, audioBitsPerSecond: 192000 });
    const chunks = [];
    recorder.addEventListener("dataavailable", (e) => e.data.size && chunks.push(e.data));
    const stopped = new Promise((res) => recorder.addEventListener("stop", res, { once: true }));

    // camera: every cut gets a move, plus punches, whips and spins on the hits
    const drawShot = (c, t, x, y, w, h, opt = {}) => {
      const v = c.el;
      const k = Math.min(1, Math.max(0, (t - c.t) / (c.end - c.t)));
      const e = k * k * (3 - 2 * k);
      const sinceBeat = ((t / T.beat) % 1) * T.beat;
      let zoom = 1.08, dx = 0, dy = 0, rot = 0;
      const m = c.fx.move;
      if (m === "push") zoom = 1.04 + 0.16 * e;
      if (m === "pull") zoom = 1.22 - 0.14 * e;
      if (m === "panL") { zoom = 1.18; dx = (0.5 - e) * w * 0.14; }
      if (m === "panR") { zoom = 1.18; dx = (e - 0.5) * w * 0.14; }
      if (m === "tilt") { zoom = 1.16; rot = (e - 0.5) * 0.06; dy = (0.5 - e) * h * 0.04; }
      if (m === "orbit") { zoom = 1.14 + 0.06 * Math.sin(e * Math.PI); rot = Math.sin(e * Math.PI * 2) * 0.025; dx = Math.cos(e * Math.PI) * w * 0.05; }
      if (c.fx.punch && !opt.noPunch) zoom += 0.07 * Math.exp(-sinceBeat / 0.09);
      if (c.fx.spin) { const s = Math.exp(-(t - c.t) / 0.16); rot += s * 0.12; zoom += s * 0.3; }
      const whip = c.fx.whip && t - c.t < 0.12 ? 1 - (t - c.t) / 0.12 : 0;
      dx += whip * w * 0.6;
      const vw = v.videoWidth || w, vh = v.videoHeight || h;
      const sc = Math.max(w / vw, h / vh) * zoom;
      ctx.save();
      ctx.translate(x + w / 2 + dx, y + h / 2 + dy);
      ctx.rotate(rot);
      if (whip) {
        // motion blur: smeared copies trailing the whip
        for (let i = 3; i >= 1; i -= 1) {
          ctx.globalAlpha = 0.22 * whip;
          ctx.drawImage(v, (-vw * sc) / 2 - i * w * 0.05, (-vh * sc) / 2, vw * sc, vh * sc);
        }
        ctx.globalAlpha = 1;
      }
      ctx.drawImage(v, (-vw * sc) / 2, (-vh * sc) / 2, vw * sc, vh * sc);
      ctx.restore();
    };
    const roundRect = (x, y, w, h, r) => {
      ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
    };
    const grade = (sec) => (sec === "Intro" ? "saturate(0.5) contrast(1.18) brightness(0.78)"
      : sec === "Break" || sec === "Build" ? "saturate(0.85) contrast(1.12) brightness(0.9)"
        : "saturate(1.25) contrast(1.16) brightness(1.02)");

    const drawFrame = (t) => {
      const sec = sectionAt(Math.floor(t / T.bar)).name;
      const hookish = sec === "Hook" || sec === "Final hook";
      ctx.save();
      ctx.fillStyle = brand.base;
      ctx.fillRect(0, 0, W, H);

      const live = cuts.filter((c) => t >= c.t && t < c.end);
      const main = live.find((c) => c.layer === "main");
      ctx.filter = grade(sec);
      if (main) {
        if (main.fx.dissolve && t - main.t < T.beat * 1.5) {
          const prev = cuts.filter((c) => c.layer === "main" && c.end <= main.t + 0.001).pop();
          if (prev) drawShot(prev, main.t - 0.001, 0, 0, W, H);
          ctx.globalAlpha = (t - main.t) / (T.beat * 1.5);
        }
        drawShot(main, t, 0, 0, W, H);
        ctx.globalAlpha = 1;
      }
      const top = live.find((c) => c.layer === "split-top");
      const bottom = live.find((c) => c.layer === "split-bottom");
      if (top && bottom) {
        const k = (t - top.t) / (top.end - top.t);
        ctx.save(); ctx.beginPath(); ctx.rect(0, 0, W, H / 2 - 3); ctx.clip(); drawShot(top, t, 0, 0, W, H / 2); ctx.restore();
        ctx.save(); ctx.beginPath(); ctx.rect(0, H / 2 + 3, W, H / 2); ctx.clip(); drawShot(bottom, t, 0, H / 2, W, H / 2); ctx.restore();
        ctx.filter = "none";
        ctx.fillStyle = brand.accent; ctx.fillRect(0, H / 2 - 3, W * Math.min(1, k * 3), 6);
      }
      ctx.filter = "none";

      // brand grade: cool shadows from the base and primary colors
      ctx.save();
      ctx.globalCompositeOperation = "soft-light";
      const bg = ctx.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, rgba(brand.primary, 0.55)); bg.addColorStop(1, rgba(brand.base, 0.85));
      ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
      ctx.restore();

      const pip = live.find((c) => c.layer === "pip");
      if (pip) {
        const inK = Math.min(1, (t - pip.t) / (T.beat * 0.5));
        const outK = Math.min(1, (pip.end - t) / (T.beat * 0.5));
        const e = 1 - Math.pow(1 - Math.min(inK, outK), 3);
        const pw = W * 0.5, ph = pw * 9 / 16;
        const x = W - pw - W * 0.06 + (1 - e) * (pw + W * 0.1);
        const y = H * 0.13;
        ctx.save();
        ctx.shadowColor = "rgba(0,0,0,.6)"; ctx.shadowBlur = 30;
        roundRect(x, y, pw, ph, 16); ctx.fillStyle = "#000"; ctx.fill();
        ctx.shadowBlur = 0; ctx.clip();
        ctx.filter = "saturate(1.2) contrast(1.1)";
        drawShot(pip, t, x, y, pw, ph, { noPunch: true });
        ctx.restore();
        ctx.save(); roundRect(x, y, pw, ph, 16); ctx.lineWidth = 3; ctx.strokeStyle = rgba(brand.accent, 0.95); ctx.stroke(); ctx.restore();
        ctx.font = `800 ${Math.round(W * 0.021)}px Arial`; ctx.fillStyle = brand.accent; ctx.textAlign = "left";
        ctx.fillText("V2  ·  LAYER", x + 14, y + ph + Math.round(W * 0.04));
      }

      // glitch slices on hits
      const glitchy = (main && main.fx.glitch && t - main.t < 0.09) || (top && top.fx.glitchEnd && top.end - t < T.beat * 0.5);
      if (glitchy) {
        sctx.clearRect(0, 0, W, H); sctx.drawImage(canvas, 0, 0);
        const g = rng(Math.floor(t * 60));
        for (let i = 0; i < 9; i += 1) {
          const y = g() * H, h = 12 + g() * 60, dx = (g() - 0.5) * 90;
          ctx.drawImage(scratch, 0, y, W, h, dx, y, W, h);
        }
        ctx.globalCompositeOperation = "screen"; ctx.globalAlpha = 0.4;
        ctx.fillStyle = brand.primary; ctx.fillRect(0, g() * H, W, 4 + g() * 10);
        ctx.fillStyle = brand.accent; ctx.fillRect(0, g() * H, W, 4 + g() * 10);
        ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1;
      }

      // light leaks in the brand colors on the hooks
      if (hookish) {
        const lx = W * (0.5 + 0.6 * Math.sin(t * 0.7)), ly = H * (0.3 + 0.25 * Math.cos(t * 0.45));
        const lg = ctx.createRadialGradient(lx, ly, 0, lx, ly, W * 0.9);
        lg.addColorStop(0, rgba(brand.accent, 0.3)); lg.addColorStop(0.5, rgba(brand.primary, 0.14)); lg.addColorStop(1, "rgba(0,0,0,0)");
        ctx.globalCompositeOperation = "screen"; ctx.fillStyle = lg; ctx.fillRect(0, 0, W, H);
        ctx.globalCompositeOperation = "source-over";
      }

      const vg = ctx.createRadialGradient(W / 2, H / 2, H * 0.25, W / 2, H / 2, H * 0.75);
      vg.addColorStop(0, "rgba(0,0,0,0)"); vg.addColorStop(1, rgba(brand.base, 0.72));
      ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
      ctx.save();
      ctx.globalAlpha = 0.07; ctx.globalCompositeOperation = "overlay";
      ctx.translate((t * 977) % 192, (t * 613) % 192); ctx.fillStyle = grainPattern; ctx.fillRect(-192, -192, W + 384, H + 384);
      ctx.restore();

      const cut = main || top;
      if (cut && cut.fx.flash) {
        const a = cut.fx.flash * Math.exp(-(t - cut.t) / 0.07);
        if (a > 0.01) { ctx.fillStyle = `rgba(255,248,232,${a * 0.85})`; ctx.fillRect(0, 0, W, H); }
      }

      // letterbox: closed for the intro, build and break, opens on each hook
      const lbFor = {
        Intro: 1, Build: 1, Break: Math.min(1, (t - S.Break.from * T.bar) / 0.3),
        Hook: Math.max(0, 1 - (t - S.Hook.from * T.bar) / 0.25),
        "Final hook": Math.max(0, 1 - (t - S["Final hook"].from * T.bar) / 0.25), Ending: 0
      };
      const lb = lbFor[sec];
      if (lb > 0) {
        ctx.fillStyle = "#000"; const bh = H * 0.1 * lb;
        ctx.fillRect(0, 0, W, bh); ctx.fillRect(0, H - bh, W, bh);
      }

      // intro title over the opening shots, with a light sweep
      if (sec === "Intro") {
        const k = t / (S.Intro.to * T.bar);
        const a = Math.min(1, Math.max(0, (k - 0.12) / 0.25)) * Math.min(1, (1 - k) / 0.1);
        ctx.save(); ctx.globalAlpha = a;
        const s = 1.06 - 0.06 * k;
        ctx.translate(W / 2, H * 0.47); ctx.scale(s, s);
        ctx.drawImage(introTitle, -introTitle.width / 2, -introTitle.height / 2);
        ctx.restore();
        const sx = -W * 0.3 + k * W * 1.6;
        const sw = ctx.createLinearGradient(sx - W * 0.15, 0, sx + W * 0.15, 0);
        sw.addColorStop(0, "rgba(255,243,214,0)"); sw.addColorStop(0.5, `rgba(255,243,214,${0.28 * a})`); sw.addColorStop(1, "rgba(255,243,214,0)");
        ctx.globalCompositeOperation = "screen"; ctx.fillStyle = sw; ctx.fillRect(0, H * 0.33, W, H * 0.28);
        ctx.globalCompositeOperation = "source-over";
      }

      if (sec !== "Ending") {
        ctx.font = `700 ${Math.round(W * 0.021)}px Arial`; ctx.textAlign = "left"; ctx.fillStyle = rgba(INK, 0.85);
        ctx.fillText(`VIBECUT STUDIO  ·  ${slate}`, W * 0.06, H * 0.055);
        ctx.textAlign = "right"; ctx.fillStyle = brand.accent;
        const tc = `${String(Math.floor(t / 60)).padStart(2, "0")}:${(t % 60).toFixed(2).padStart(5, "0")}`;
        ctx.fillText(`${sec.toUpperCase()}  ${tc}`, W * 0.94, H * 0.055);
      }

      // the song's waveform, live from the mix
      analyser.getByteFrequencyData(bins);
      analyser.getByteTimeDomainData(wave);
      if (sec !== "Ending") {
        const n = 48, base = H * 0.93, maxH = H * (hookish ? 0.075 : 0.045), bw = (W * 0.88) / n;
        const wg = ctx.createLinearGradient(W * 0.06, 0, W * 0.94, 0);
        wg.addColorStop(0, brand.primary); wg.addColorStop(0.5, INK); wg.addColorStop(1, brand.accent);
        ctx.fillStyle = wg; ctx.globalAlpha = 0.92;
        for (let i = 0; i < n; i += 1) {
          const v = bins[Math.floor((i < n / 2 ? n / 2 - i : i - n / 2) * 1.6) + 1] / 255;
          const h = Math.max(2, v * v * maxH);
          ctx.fillRect(W * 0.06 + i * bw + 1, base - h, bw - 3, h * 2);
        }
        ctx.globalAlpha = 1;
      }

      // kinetic lyrics, one word per half beat
      const cap = captions.find((c) => t >= c.t && t < c.end);
      if (cap && sec !== "Ending" && sec !== "Intro") {
        const size = Math.round(W * (cap.words.length > 3 ? 0.085 : 0.11));
        ctx.font = `900 ${size}px Arial`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        const shown = Math.min(cap.words.length, 1 + Math.floor((t - cap.t) / (T.beat * 0.5)));
        const lines = []; let line = [];
        cap.words.forEach((w) => { const test = [...line, w].join(" "); if (ctx.measureText(test).width > W * 0.84 && line.length) { lines.push(line); line = [w]; } else line.push(w); });
        if (line.length) lines.push(line);
        let idx = 0;
        const y0 = H * 0.7 - ((lines.length - 1) * size * 1.05) / 2;
        const fade = Math.min(1, (cap.end - t) / 0.15);
        lines.forEach((ln, li) => {
          const full = ctx.measureText(ln.join(" ")).width;
          let x = W / 2 - full / 2;
          ln.forEach((w) => {
            const ww = ctx.measureText(w).width;
            if (idx < shown) {
              const age = (t - cap.t) - idx * T.beat * 0.5;
              const pop = 1 + 0.35 * Math.exp(-age / 0.06);
              ctx.save(); ctx.translate(x + ww / 2, y0 + li * size * 1.05); ctx.scale(pop, pop);
              ctx.globalAlpha = fade;
              ctx.lineWidth = size * 0.12; ctx.strokeStyle = rgba(brand.base, 0.7); ctx.strokeText(w, 0, 0);
              ctx.fillStyle = idx === cap.words.length - 1 ? brand.accent : INK; ctx.fillText(w, 0, 0);
              ctx.restore();
            }
            x += ww + ctx.measureText(" ").width; idx += 1;
          });
        });
        ctx.textBaseline = "alphabetic";
      }

      if (sec === "Ending") {
        const k = t - END_BAR * T.bar;
        const flash = Math.exp(-k / 0.12);
        const scale = 1 + 0.25 * Math.exp(-k / 0.1);
        ctx.fillStyle = brand.base; ctx.fillRect(0, 0, W, H);
        const rg = ctx.createRadialGradient(W / 2, H * 0.47, 0, W / 2, H * 0.47, W * 0.85);
        rg.addColorStop(0, rgba(brand.primary, 0.45)); rg.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = rg; ctx.fillRect(0, 0, W, H);
        ctx.save(); ctx.translate(W / 2, H * 0.46); ctx.scale(scale, scale);
        ctx.drawImage(endTitle, -endTitle.width / 2, -endTitle.height / 2);
        ctx.restore();
        ctx.textAlign = "center"; ctx.fillStyle = rgba(INK, Math.min(1, k / 0.4));
        ctx.font = `700 ${Math.round(W * 0.034)}px Arial`;
        ctx.fillText("CUT IN VIBECUT STUDIO", W / 2, H * 0.63);
        ctx.font = `600 ${Math.round(W * 0.026)}px Arial`; ctx.fillStyle = rgba(brand.accent, Math.min(1, k / 0.6));
        ctx.fillText(`ORIGINAL SONG  ·  ${slate}`, W / 2, H * 0.67);
        ctx.strokeStyle = rgba(INK, 0.8); ctx.lineWidth = 3; ctx.beginPath();
        for (let i = 0; i < wave.length; i += 1) {
          const x = W * 0.12 + (i / (wave.length - 1)) * W * 0.76;
          const y = H * 0.77 + ((wave[i] - 128) / 128) * H * 0.06;
          if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        }
        ctx.stroke();
        if (flash > 0.01) { ctx.fillStyle = `rgba(255,248,232,${flash})`; ctx.fillRect(0, 0, W, H); }
        const out = Math.max(0, (k - (TAIL - 0.5)) / 0.5);
        if (out > 0) { ctx.fillStyle = `rgba(0,0,0,${out})`; ctx.fillRect(0, 0, W, H); }
      }

      ctx.fillStyle = brand.accent;
      ctx.fillRect(0, H - 4, W * Math.min(1, t / T.duration), 4);
      ctx.restore();
    };

    const drive = (t) => {
      cuts.forEach((c) => {
        if (!c.ready && t >= c.prep) {
          c.ready = true; c.el.pause(); c.el.playbackRate = c.rate || 1;
          try { c.el.currentTime = c.inPoint; } catch (e) { /* not seekable yet */ }
        }
        if (!c.started && t >= c.t - 0.02) { c.started = true; c.el.playbackRate = c.rate || 1; c.el.play().catch(() => {}); }
        if (c.started && !c.done && t >= c.end) { c.done = true; if (!cuts.some((o) => o !== c && o.el === c.el && t >= o.t && t < o.end)) c.el.pause(); }
      });
    };

    opts.onStatus?.("Rendering");
    drive(0);
    await Promise.all(cuts.filter((c) => c.ready).map((c) => waitFor(c.el, "seeked").catch(() => {})));
    recorder.start(250);
    await ac.resume();
    const t0 = ac.currentTime + 0.1;
    player.start(t0);
    await new Promise((resolve) => {
      const tick = () => {
        const t = Math.max(0, ac.currentTime - t0);
        drive(t + 0.04);
        drawFrame(t);
        opts.onProgress?.(t / T.duration);
        if (t >= T.duration) { resolve(); return; }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    // post-roll: hold the last frame a moment so the encoder drains before the recorder stops
    await new Promise((resolve) => {
      const until = performance.now() + 1500;
      const hold = () => { drawFrame(T.duration); if (performance.now() >= until) resolve(); else requestAnimationFrame(hold); };
      requestAnimationFrame(hold);
    });
    recorder.stop();
    await stopped;
    await ac.close();
    pools.flat().forEach(({ v }) => { v.pause(); v.removeAttribute("src"); v.load(); });
    if (opts.monitor && canvas.parentNode) canvas.remove();
    return new Blob(chunks, { type: mime.split(";")[0] });
  }

  // the song on its own, as a 16-bit stereo WAV
  async function songWav(st, opts = {}) {
    const buf = await buildSong(st, opts);
    const ch = [buf.getChannelData(0), buf.getChannelData(1)];
    const n = buf.length;
    const view = new DataView(new ArrayBuffer(44 + n * 4));
    const str = (o, s) => [...s].forEach((c, i) => view.setUint8(o + i, c.charCodeAt(0)));
    str(0, "RIFF"); view.setUint32(4, 36 + n * 4, true); str(8, "WAVE"); str(12, "fmt ");
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 2, true);
    view.setUint32(24, buf.sampleRate, true); view.setUint32(28, buf.sampleRate * 4, true);
    view.setUint16(32, 4, true); view.setUint16(34, 16, true); str(36, "data"); view.setUint32(40, n * 4, true);
    for (let i = 0, o = 44; i < n; i += 1) {
      for (let c = 0; c < 2; c += 1, o += 2) view.setInt16(o, Math.max(-1, Math.min(1, ch[c][i])) * 32767, true);
    }
    return new Blob([view], { type: "audio/wav" });
  }

  window.VibeCutMV = { SECTIONS, DEFAULT_BRAND, timing, buildSong, songWav, planCuts, timelineClips, render };
})();
