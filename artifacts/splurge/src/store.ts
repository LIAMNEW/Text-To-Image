import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ConciergeItem, DiscountCard } from "@workspace/api-client-react";

export type Vibe = {
  luxury: number;
  social: number;
  nature: number;
  urban: number;
  adventure: number;
  calm: number;
};

export type Scope = "local" | "national" | "international";
export type CategorySeed = "blended" | "holiday" | "shopping" | "experiences" | "cars";

export const ZERO_VIBE: Vibe = {
  luxury: 0,
  social: 0,
  nature: 0,
  urban: 0,
  adventure: 0,
  calm: 0,
};

type ReceiptItem = {
  id: number;
  title: string;
  price: number;
  currency: string;
  category: string;
  location: string;
  externalUrl?: string | null;
  priceSource?: string;
  lastVerifiedAt?: string | null;
};

type Receipt = {
  items: ReceiptItem[];
  subtotal: number;
  remainder: number;
  currency: string;
  narrative: string;
};

type State = {
  budget: number;
  scope: Scope;
  category: CategorySeed;
  vibe: Vibe;
  vibeCount: number;
  rightSwiped: number[];
  receipt: Receipt | null;
  watching: DiscountCard[];
  conciergeKept: ConciergeItem[];
  setBudget: (n: number) => void;
  setScope: (s: Scope) => void;
  setCategory: (c: CategorySeed) => void;
  addVibe: (v: Vibe) => void;
  resetVibe: () => void;
  pushRight: (id: number) => void;
  removeRight: (id: number) => void;
  setReceipt: (r: Receipt | null) => void;
  addWatching: (d: DiscountCard) => void;
  removeWatching: (id: string) => void;
  setConciergeKept: (items: ConciergeItem[]) => void;
  reset: () => void;
};

export const useStore = create<State>()(
  persist(
    (set) => ({
      budget: 0,
      scope: "national",
      category: "blended",
      vibe: { ...ZERO_VIBE },
      vibeCount: 0,
      rightSwiped: [],
      receipt: null,
      watching: [],
      conciergeKept: [],
      setBudget: (n) => set({ budget: n }),
      setScope: (s) => set({ scope: s }),
      setCategory: (c) => set({ category: c }),
      addVibe: (v) =>
        set((state) => {
          const merged: Vibe = { ...state.vibe };
          (Object.keys(merged) as (keyof Vibe)[]).forEach((k) => {
            merged[k] = merged[k] + v[k];
          });
          return { vibe: merged, vibeCount: state.vibeCount + 1 };
        }),
      resetVibe: () => set({ vibe: { ...ZERO_VIBE }, vibeCount: 0 }),
      pushRight: (id) =>
        set((state) => ({
          rightSwiped: state.rightSwiped.includes(id)
            ? state.rightSwiped
            : [...state.rightSwiped, id],
        })),
      removeRight: (id) =>
        set((state) => ({ rightSwiped: state.rightSwiped.filter((x) => x !== id) })),
      setReceipt: (r) => set({ receipt: r }),
      addWatching: (d) =>
        set((state) => ({
          watching: state.watching.find((w) => w.id === d.id)
            ? state.watching
            : [d, ...state.watching].slice(0, 40),
        })),
      removeWatching: (id) =>
        set((state) => ({ watching: state.watching.filter((w) => w.id !== id) })),
      setConciergeKept: (items) => set({ conciergeKept: items }),
      reset: () =>
        set({
          budget: 0,
          scope: "national",
          category: "blended",
          vibe: { ...ZERO_VIBE },
          vibeCount: 0,
          rightSwiped: [],
          receipt: null,
          conciergeKept: [],
          // watching list intentionally persists across resets — it's the daily-return surface
        }),
    }),
    { name: "splurge-state" },
  ),
);

export function normalizedVibe(v: Vibe, count: number): Vibe {
  if (count === 0) return { ...ZERO_VIBE };
  const out = { ...v };
  (Object.keys(out) as (keyof Vibe)[]).forEach((k) => {
    out[k] = out[k] / count;
  });
  return out;
}

export function formatMoney(n: number, currency = "AUD"): string {
  const symbol = currency === "USD" ? "$" : currency === "EUR" ? "€" : currency === "GBP" ? "£" : "$";
  const rounded = Math.round(n);
  return `${symbol}${rounded.toLocaleString("en-AU")}`;
}

export function formatVerified(iso?: string | null): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return new Date(t).toLocaleDateString("en-AU", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

const FRESH_WINDOW_MS = 1000 * 60 * 60 * 24 * 7;

export function isLive(priceSource?: string, lastVerifiedAt?: string | null): boolean {
  if (priceSource !== "live") return false;
  if (!lastVerifiedAt) return false;
  const t = Date.parse(lastVerifiedAt);
  if (Number.isNaN(t)) return false;
  return Date.now() - t < FRESH_WINDOW_MS;
}

export function isStale(priceSource?: string, lastVerifiedAt?: string | null): boolean {
  if (priceSource === "stale") return true;
  if (priceSource === "live" && lastVerifiedAt) {
    const t = Date.parse(lastVerifiedAt);
    if (!Number.isNaN(t) && Date.now() - t >= FRESH_WINDOW_MS) return true;
  }
  return false;
}

export function merchantOf(url?: string | null): string | null {
  if (!url) return null;
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    return host;
  } catch {
    return null;
  }
}

export function formatExpiry(iso?: string | null): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const ms = t - Date.now();
  if (ms <= 0) return "Just expired";
  const days = Math.floor(ms / (1000 * 60 * 60 * 24));
  if (days < 1) {
    const hours = Math.max(1, Math.floor(ms / (1000 * 60 * 60)));
    return `Ends in ${hours}h`;
  }
  if (days <= 6) return `Ends in ${days}d`;
  if (days <= 30) return `Ends in ${Math.ceil(days / 7)}w`;
  return new Date(t).toLocaleDateString("en-AU", { day: "numeric", month: "short" });
}
