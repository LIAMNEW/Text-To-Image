import { useEffect, useState, useCallback, useSyncExternalStore } from "react";

export type SoundName = "swipe" | "commit" | "print";

const STORAGE_KEY = "splurge-sound";
type Pref = "on" | "off";

// Bundled MP3 cues (royalty-free, generated in-house with ffmpeg):
//   - swipe.mp3       — paper-friction band-passed noise burst (~90ms)
//   - commit.mp3      — mechanical low-frequency thump (~100ms)
//   - print-row.mp3   — dot-matrix high-pass tick (~35ms)
// Files live in artifacts/splurge/public/sounds/ and are served from
// the artifact's BASE_URL by Vite/static hosting at /sounds/*.mp3.
const BASE = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
const URL_BY_NAME: Record<SoundName, string> = {
  swipe: `${BASE}/sounds/swipe.mp3`,
  commit: `${BASE}/sounds/commit.mp3`,
  print: `${BASE}/sounds/print-row.mp3`,
};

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

function reducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// Pre-decode each cue once so playback is allocation-free at click time.
// We keep a small pool per cue to allow rapid overlapping plays
// (e.g. printer-row stagger fires every 90ms).
const POOL_SIZE = 3;
const pools: Partial<Record<SoundName, HTMLAudioElement[]>> = {};
const cursors: Partial<Record<SoundName, number>> = {};

function getPool(name: SoundName): HTMLAudioElement[] | null {
  if (typeof window === "undefined") return null;
  let pool = pools[name];
  if (!pool) {
    const url = URL_BY_NAME[name];
    if (!url) return null;
    pool = [];
    for (let i = 0; i < POOL_SIZE; i++) {
      const a = new Audio(url);
      a.preload = "auto";
      a.volume = name === "print" ? 0.5 : 0.7;
      pool.push(a);
    }
    pools[name] = pool;
    cursors[name] = 0;
  }
  return pool;
}

export function playSound(name: SoundName) {
  if (getPref() === "off") return;
  if (reducedMotion()) return;
  const pool = getPool(name);
  if (!pool) return;
  const cursor = cursors[name] ?? 0;
  const a = pool[cursor % pool.length];
  cursors[name] = (cursor + 1) % pool.length;
  try {
    a.currentTime = 0;
    // Browsers reject .play() outside a user gesture — swallow that quietly
    // so the public /r/:slug page stays silent until the visitor interacts.
    const p = a.play();
    if (p && typeof p.catch === "function") p.catch(() => undefined);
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
