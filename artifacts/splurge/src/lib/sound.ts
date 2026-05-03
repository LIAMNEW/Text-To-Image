import { useEffect, useState, useCallback, useSyncExternalStore } from "react";

export type SoundName = "swipe" | "commit" | "print";

const STORAGE_KEY = "splurge-sound";
type Pref = "on" | "off";

function readPref(): Pref {
  if (typeof window === "undefined") return "on";
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === "off") return "off";
    return "on";
  } catch {
    return "on";
  }
}

function writePref(p: Pref) {
  try {
    window.localStorage.setItem(STORAGE_KEY, p);
  } catch {
    // ignore (private mode etc.)
  }
}

const listeners = new Set<() => void>();
let cachedPref: Pref | null = null;

function getPref(): Pref {
  if (cachedPref === null) cachedPref = readPref();
  return cachedPref;
}
function setPref(p: Pref) {
  cachedPref = p;
  writePref(p);
  listeners.forEach((fn) => fn());
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

let ctx: AudioContext | null = null;
function ensureCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (ctx) return ctx;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    ctx = new Ctor();
  } catch {
    ctx = null;
  }
  return ctx;
}

function reducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// Synthesised cues — keeps bundle small, sidesteps audio licensing,
// and gives us tactile control over envelope per sound.
function playSwipe(c: AudioContext) {
  const t = c.currentTime;
  // Short white-noise burst with a soft band-pass — paper-friction feel.
  const dur = 0.09;
  const buffer = c.createBuffer(1, Math.floor(c.sampleRate * dur), c.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) {
    const decay = 1 - i / data.length;
    data[i] = (Math.random() * 2 - 1) * decay * decay;
  }
  const src = c.createBufferSource();
  src.buffer = buffer;
  const filter = c.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = 2200;
  filter.Q.value = 0.9;
  const gain = c.createGain();
  gain.gain.setValueAtTime(0.12, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(filter).connect(gain).connect(c.destination);
  src.start(t);
  src.stop(t + dur);
}

function playCommit(c: AudioContext) {
  const t = c.currentTime;
  // Mechanical click — short low-frequency thump + tick.
  const thump = c.createOscillator();
  thump.type = "triangle";
  thump.frequency.setValueAtTime(180, t);
  thump.frequency.exponentialRampToValueAtTime(60, t + 0.08);
  const thumpGain = c.createGain();
  thumpGain.gain.setValueAtTime(0.18, t);
  thumpGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
  thump.connect(thumpGain).connect(c.destination);
  thump.start(t);
  thump.stop(t + 0.12);

  const tickBuf = c.createBuffer(1, Math.floor(c.sampleRate * 0.04), c.sampleRate);
  const td = tickBuf.getChannelData(0);
  for (let i = 0; i < td.length; i++) {
    td[i] = (Math.random() * 2 - 1) * (1 - i / td.length);
  }
  const tick = c.createBufferSource();
  tick.buffer = tickBuf;
  const tg = c.createGain();
  tg.gain.setValueAtTime(0.08, t);
  tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
  tick.connect(tg).connect(c.destination);
  tick.start(t);
  tick.stop(t + 0.05);
}

function playPrint(c: AudioContext) {
  const t = c.currentTime;
  // Dot-matrix tick: very short noise burst with high-pass.
  const dur = 0.035;
  const buf = c.createBuffer(1, Math.floor(c.sampleRate * dur), c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) {
    d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
  }
  const src = c.createBufferSource();
  src.buffer = buf;
  const hp = c.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 3200;
  const gain = c.createGain();
  gain.gain.setValueAtTime(0.07, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(hp).connect(gain).connect(c.destination);
  src.start(t);
  src.stop(t + dur);
}

export function playSound(name: SoundName) {
  if (getPref() === "off") return;
  if (reducedMotion()) return;
  const c = ensureCtx();
  if (!c) return;
  // Browsers require a user gesture to unlock the AudioContext.
  if (c.state === "suspended") {
    c.resume().catch(() => undefined);
  }
  try {
    if (name === "swipe") playSwipe(c);
    else if (name === "commit") playCommit(c);
    else if (name === "print") playPrint(c);
  } catch {
    // best-effort
  }
}

export function useSoundPref(): { pref: Pref; toggle: () => void } {
  const pref = useSyncExternalStore(subscribe, getPref, () => "on" as Pref);
  const toggle = useCallback(() => setPref(pref === "on" ? "off" : "on"), [pref]);
  return { pref, toggle };
}

export function useSound() {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return useCallback(
    (name: SoundName) => {
      if (!ready) return;
      playSound(name);
    },
    [ready],
  );
}
