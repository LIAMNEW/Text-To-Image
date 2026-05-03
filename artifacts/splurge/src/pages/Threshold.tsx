import { useState, useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { motion } from "framer-motion";
import { useStore, type Scope, type CategorySeed } from "../store";

const SCOPES: { v: Scope; label: string }[] = [
  { v: "local", label: "Local" },
  { v: "national", label: "National" },
  { v: "international", label: "International" },
];

const CATEGORIES: { v: CategorySeed; label: string }[] = [
  { v: "blended", label: "Blended" },
  { v: "holiday", label: "Holiday" },
  { v: "shopping", label: "Shopping" },
  { v: "experiences", label: "Experiences" },
  { v: "cars", label: "Cars" },
];

export default function Threshold() {
  const [, setLocation] = useLocation();
  const setBudget = useStore((s) => s.setBudget);
  const setScope = useStore((s) => s.setScope);
  const setCategory = useStore((s) => s.setCategory);
  const scope = useStore((s) => s.scope);
  const category = useStore((s) => s.category);
  const watchingCount = useStore((s) => s.watching.length);
  const persistedBudget = useStore((s) => s.budget);
  // Seed the local input from the persisted store budget so a user
  // returning via Back from /calibration sees their previous figure
  // instead of an empty field.
  const [raw, setRaw] = useState(() =>
    persistedBudget > 0 ? String(persistedBudget) : "",
  );
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    // Do NOT reset() on every mount — that wipes a user's swipes/budget
    // when they hit Back from /calibration. The store is only reset
    // explicitly via the Receipt page's "Begin again" or when the user
    // changes the budget below.
    const t = setTimeout(() => inputRef.current?.focus(), 400);
    return () => clearTimeout(t);
  }, []);

  const numeric = Number(raw.replace(/[^0-9]/g, ""));
  const valid = numeric >= 50;

  const begin = () => {
    if (!valid) return;
    setBudget(numeric);
    setLocation("/calibration");
  };

  const formatted = numeric > 0 ? numeric.toLocaleString("en-AU") : "";

  return (
    <div className="relative min-h-screen w-full paper-noise overflow-hidden">
      <div className="absolute top-0 left-0 right-0 px-6 pt-6 flex items-center justify-between">
        <div className="eyebrow">SPLURGE</div>
        <div className="eyebrow">No. 001 — A private members' club</div>
      </div>

      <div className="min-h-screen w-full flex flex-col items-center justify-center px-6 py-24">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.8, delay: 0.1, ease: [0.32, 0.72, 0, 1] }}
          className="w-full max-w-xl"
        >
          <div className="eyebrow text-center mb-8">— A simple question —</div>
          <h1 className="serif text-center text-[44px] sm:text-[64px] leading-[1.05] mb-12">
            What can you afford,<br />
            <span className="serif-it">today?</span>
          </h1>

          <div className="flex items-baseline justify-center gap-2 mb-10 num">
            <span className="serif text-[56px] sm:text-[72px] text-mute leading-none">$</span>
            <input
              ref={inputRef}
              type="text"
              inputMode="numeric"
              value={formatted}
              onChange={(e) => setRaw(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && begin()}
              placeholder="0"
              className="serif text-[88px] sm:text-[120px] leading-none w-full max-w-[420px] text-center placeholder:text-rule-strong outline-none caret-accent num"
              aria-label="Budget"
            />
          </div>

          <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-3 mb-3">
            {SCOPES.map((s, i) => (
              <button
                key={s.v}
                onClick={() => setScope(s.v)}
                className="relative pb-1 transition-opacity duration-300"
              >
                <span
                  className={
                    "text-[13px] tracking-wide " +
                    (scope === s.v ? "text-ink" : "text-mute hover:text-ink")
                  }
                >
                  {s.label}
                </span>
                {scope === s.v && (
                  <motion.span
                    layoutId="scope-underline"
                    className="absolute left-0 right-0 -bottom-0.5 h-px bg-ink"
                    transition={{ duration: 0.4, ease: [0.32, 0.72, 0, 1] }}
                  />
                )}
                {i < SCOPES.length - 1 && (
                  <span className="absolute -right-3 top-0 text-mute">·</span>
                )}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 mb-12">
            {CATEGORIES.map((c) => (
              <button
                key={c.v}
                onClick={() => setCategory(c.v)}
                className={
                  "text-[11px] uppercase tracking-[0.18em] transition-colors duration-300 " +
                  (category === c.v ? "text-accent" : "text-mute hover:text-ink")
                }
              >
                {c.label}
              </button>
            ))}
          </div>

          <div className="flex justify-center mb-12">
            <motion.button
              onClick={begin}
              disabled={!valid}
              animate={{ opacity: valid ? 1 : 0.25 }}
              transition={{ duration: 0.4 }}
              className="serif-it text-[20px] tracking-wide pb-1 border-b border-ink hover:border-accent hover:text-accent transition-colors duration-400"
            >
              Begin the Stack →
            </motion.button>
          </div>

          {/* Three doors */}
          <div className="border-t border-rule pt-8">
            <div className="eyebrow text-center mb-5">— Or come in another way —</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Door
                label="Compose with the Concierge"
                description="A sentence in. A composed day out."
                onClick={() => setLocation("/concierge")}
              />
              <Door
                label="Today's Finds"
                description={
                  watchingCount > 0
                    ? `Live discounts · ${watchingCount} on your watch list`
                    : "Live discounts, swipe to watch"
                }
                onClick={() => setLocation("/discounts")}
                accent
              />
            </div>
          </div>
        </motion.div>
      </div>

      <div className="absolute bottom-6 left-0 right-0 px-6 flex items-center justify-between">
        <div className="eyebrow">Est. 2026</div>
        <div className="eyebrow">A record of good decisions</div>
      </div>
    </div>
  );
}

function Door({
  label,
  description,
  onClick,
  accent,
}: {
  label: string;
  description: string;
  onClick: () => void;
  accent?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className={
        "group text-left border border-rule px-5 py-4 hover:border-ink transition-colors duration-300 bg-card/60 " +
        (accent ? "hover:bg-card" : "")
      }
    >
      <div
        className={
          "serif-it text-[20px] leading-tight mb-1 " +
          (accent ? "text-accent group-hover:text-ink" : "text-ink group-hover:text-accent")
        }
      >
        {label} →
      </div>
      <div className="text-[12px] text-mute leading-snug">{description}</div>
    </button>
  );
}
