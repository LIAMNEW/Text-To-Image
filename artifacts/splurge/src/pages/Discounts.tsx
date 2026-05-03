import { useState, useEffect, useMemo, useRef } from "react";
import { useLocation } from "wouter";
import {
  motion,
  useMotionValue,
  useTransform,
  animate,
  AnimatePresence,
} from "framer-motion";
import { useGetDiscounts, type DiscountCard } from "@workspace/api-client-react";
import { useStore, formatMoney, formatExpiry, merchantOf, type Scope } from "../store";
import { useSound } from "../lib/sound";
import SoundToggle from "../components/SoundToggle";

const SCOPES: { v: Scope; label: string }[] = [
  { v: "local", label: "Local" },
  { v: "national", label: "National" },
  { v: "international", label: "International" },
];

const CATEGORIES: { v: string; label: string }[] = [
  { v: "blended", label: "Everything" },
  { v: "shopping", label: "Shopping" },
  { v: "experiences", label: "Experiences" },
  { v: "holiday", label: "Holiday" },
  { v: "cars", label: "Cars" },
];

export default function Discounts() {
  const [, setLocation] = useLocation();
  const scope = useStore((s) => s.scope);
  const setScope = useStore((s) => s.setScope);
  const budget = useStore((s) => s.budget);
  const watching = useStore((s) => s.watching);
  const addWatching = useStore((s) => s.addWatching);
  const removeWatching = useStore((s) => s.removeWatching);
  const setReceipt = useStore((s) => s.setReceipt);
  const reset = useStore((s) => s.reset);
  const [category, setCategory] = useState<string>("blended");
  const [showWatching, setShowWatching] = useState(false);

  const seenIdsRef = useRef<Set<string>>(new Set());
  const reqSeqRef = useRef(0);
  const [deck, setDeck] = useState<DiscountCard[]>([]);
  const [keptCount, setKeptCount] = useState(0);
  const fetchMutation = useGetDiscounts();

  const fetchMore = (reset = false) => {
    if (fetchMutation.isPending && !reset) return;
    if (reset) {
      seenIdsRef.current.clear();
      setDeck([]);
    }
    const seq = ++reqSeqRef.current;
    const exclude = Array.from(seenIdsRef.current);
    fetchMutation.mutate(
      {
        data: {
          scope,
          budget: budget > 0 ? budget : null,
          category:
            category === "blended"
              ? "blended"
              : (category as "shopping" | "experiences" | "holiday" | "cars"),
          excludeIds: exclude,
          limit: 30,
        },
      },
      {
        onSuccess: (cards) => {
          if (seq !== reqSeqRef.current) return;
          // Rotation: if the backend has nothing new for our exclude
          // set, reset the seen list and re-request so the deck stays
          // continuous even after we've cycled the cached pool.
          if (cards.length === 0 && exclude.length > 0 && !reset) {
            seenIdsRef.current.clear();
            fetchMore(false);
            return;
          }
          const fresh: DiscountCard[] = [];
          for (const c of cards) {
            if (!seenIdsRef.current.has(c.id)) {
              seenIdsRef.current.add(c.id);
              fresh.push(c);
            }
          }
          if (reset) setDeck(fresh);
          else setDeck((d) => [...d, ...fresh]);
        },
      },
    );
  };

  // initial + on filter change
  useEffect(() => {
    fetchMore(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, category, budget]);

  const composeReceiptFromWatching = () => {
    if (watching.length === 0) return;
    // Honest mixed-currency receipt: group by currency, compute a
    // per-currency subtotal + savings, and surface the breakdown in the
    // narrative instead of silently dropping the off-currency items
    // from the headline total. The header currency is the modal one
    // (most-watched) and its subtotal is the modal-currency subtotal —
    // never the sum of mixed currencies pretending to be one number.
    type Bucket = { count: number; total: number; saved: number };
    const byCurrency = new Map<string, Bucket>();
    for (const w of watching) {
      const e = byCurrency.get(w.currency) ?? { count: 0, total: 0, saved: 0 };
      e.count += 1;
      e.total += w.discountedPrice;
      e.saved += w.originalPrice - w.discountedPrice;
      byCurrency.set(w.currency, e);
    }
    const buckets = [...byCurrency.entries()].sort(
      (a, b) => b[1].count - a[1].count,
    );
    const headerCurrency = buckets[0][0];
    const headerSubtotal = Math.round(buckets[0][1].total);
    const fmt = (n: number) =>
      Math.round(n).toLocaleString("en-AU");
    const breakdownLines = buckets
      .map(
        ([cur, v]) =>
          `${v.count} in ${cur} · ${cur} ${fmt(v.total)} (saved ${fmt(v.saved)})`,
      )
      .join(" · ");
    const mixNote =
      buckets.length > 1
        ? ` Currencies aren't summed — each is tallied on its own. Open each at the merchant before the window closes.`
        : ` Open each at the merchant before the window closes.`;
    const receipt = {
      items: watching.map((w, idx) => ({
        id: -(idx + 1) - 5000,
        title: w.title,
        price: w.discountedPrice,
        currency: w.currency,
        category: w.category,
        location: `${w.merchant} · ${w.location}`,
        externalUrl: w.externalUrl,
        priceSource: "live",
        lastVerifiedAt: w.fetchedAt,
      })),
      subtotal: headerSubtotal,
      remainder: 0,
      currency: headerCurrency,
      narrative: `Today's finds, kept and tallied — ${breakdownLines}.${mixNote}`,
    };
    setReceipt(receipt);
    setLocation("/receipt");
  };

  // refill — also triggers when the deck hits 0 so the swipe stream
  // never stalls (e.g. after a transient backend failure).
  useEffect(() => {
    if (deck.length <= 4 && !fetchMutation.isPending) {
      fetchMore(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deck.length]);

  const top = deck[0];
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const rotate = useTransform(x, [-300, 0, 300], [-15, 0, 15]);
  const yesGlow = useTransform(x, [0, 180], [0, 1]);
  const noFade = useTransform(x, [-180, 0], [1, 0]);
  const playSound = useSound();

  const consume = (kept: boolean) => {
    playSound("swipe");
    if (top && kept) {
      addWatching(top);
      setKeptCount((c) => c + 1);
    }
    setDeck((d) => d.slice(1));
    x.set(0);
    y.set(0);
  };

  const onDragEnd = (
    _e: unknown,
    info: { offset: { x: number; y: number } },
  ) => {
    if (info.offset.x > 120) {
      animate(x, 800, { duration: 0.45, ease: [0.32, 0.72, 0, 1] }).then(() =>
        consume(true),
      );
    } else if (info.offset.x < -120) {
      animate(x, -800, { duration: 0.45, ease: [0.32, 0.72, 0, 1] }).then(() =>
        consume(false),
      );
    } else {
      animate(x, 0, { duration: 0.4 });
      animate(y, 0, { duration: 0.4 });
    }
  };

  const totalSavings = useMemo(
    () => watching.reduce((s, w) => s + (w.originalPrice - w.discountedPrice), 0),
    [watching],
  );

  return (
    <div className="relative min-h-screen w-full overflow-hidden paper-noise">
      <div className="absolute top-0 left-0 right-0 px-6 pt-6 flex items-center justify-between z-30">
        <button
          onClick={() => {
            reset();
            setLocation("/");
          }}
          className="eyebrow hover:text-ink"
        >
          ← Begin again
        </button>
        <div className="eyebrow">SPLURGE / TODAY'S FINDS</div>
        <div className="flex items-center gap-4">
          <SoundToggle />
          <button
            onClick={() => setShowWatching((v) => !v)}
            className="eyebrow num hover:text-ink"
          >
            {watching.length} watching
          </button>
        </div>
      </div>

      {/* filters */}
      <div className="absolute top-14 left-0 right-0 px-6 z-20 bg-paper/95 pt-2 pb-3 backdrop-blur-sm">
        <div className="max-w-2xl mx-auto flex flex-col items-center gap-2">
          <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1">
            {SCOPES.map((s) => (
              <button
                key={s.v}
                onClick={() => setScope(s.v)}
                className={
                  "text-[12px] tracking-wide pb-0.5 border-b " +
                  (scope === s.v
                    ? "text-ink border-ink"
                    : "text-mute border-transparent hover:text-ink")
                }
              >
                {s.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
            {CATEGORIES.map((c) => (
              <button
                key={c.v}
                onClick={() => setCategory(c.v)}
                className={
                  "text-[10px] uppercase tracking-[0.18em] " +
                  (category === c.v ? "text-accent" : "text-mute hover:text-ink")
                }
              >
                {c.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* card */}
      <div className="absolute inset-0 flex items-center justify-center px-6 pt-44 pb-28">
        <div className="relative w-full max-w-[420px] aspect-[3/4.2] max-h-[calc(100vh-200px)]">
          {deck[1] && (
            <div
              className="absolute inset-0 bg-card border border-rule"
              style={{
                transform: "translateY(8px) scale(0.97)",
                opacity: 0.6,
                boxShadow:
                  "0 1px 2px rgba(26,24,20,0.04), 0 12px 40px rgba(26,24,20,0.06)",
              }}
            />
          )}
          <AnimatePresence mode="popLayout">
            {top ? (
              <motion.div
                key={top.id}
                initial={{ opacity: 0, scale: 0.98 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.4, ease: [0.32, 0.72, 0, 1] }}
                drag
                dragConstraints={{ top: 0, bottom: 0, left: 0, right: 0 }}
                dragElastic={0.5}
                style={{ x, y, rotate }}
                onDragEnd={onDragEnd}
                whileTap={{ cursor: "grabbing" }}
                className="absolute inset-0 cursor-grab bg-card border border-rule overflow-hidden"
              >
                <DiscountFront card={top} />
                <motion.div
                  style={{ opacity: yesGlow }}
                  className="absolute inset-0 pointer-events-none"
                >
                  <div className="absolute inset-0 ring-[6px] ring-accent ring-inset" />
                </motion.div>
                <motion.div
                  style={{ opacity: noFade }}
                  className="absolute inset-0 pointer-events-none bg-paper/40 mix-blend-saturation"
                />
              </motion.div>
            ) : (
              <div className="absolute inset-0 flex items-center justify-center">
                <div className="serif-it text-[22px] text-mute">
                  {fetchMutation.isPending
                    ? "Sourcing today's finds…"
                    : fetchMutation.isError
                      ? "The deal desk is closed. Try again."
                      : "No more finds in this filter."}
                </div>
              </div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* footer */}
      <div className="absolute bottom-0 left-0 right-0 px-6 pb-6 pt-3 z-30">
        <div className="max-w-2xl mx-auto">
          <div className="flex items-center justify-between mb-3">
            <span className="eyebrow num">
              {keptCount} kept today · {formatMoney(totalSavings)} saved
            </span>
            <span className="eyebrow num">{deck.length} in deck</span>
          </div>
          <div className="flex items-center justify-between">
            <button
              onClick={() => consume(false)}
              className="eyebrow hover:text-ink"
              disabled={!top}
            >
              ← skip
            </button>
            <button
              onClick={() => fetchMore(true)}
              className="serif-it text-[16px] text-mute hover:text-accent transition-colors duration-300"
            >
              ↻ refresh deck
            </button>
            <button
              onClick={() => consume(true)}
              className="eyebrow text-accent"
              disabled={!top}
            >
              watch →
            </button>
          </div>
        </div>
      </div>

      {/* Watching drawer */}
      <AnimatePresence>
        {showWatching && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 bg-paper/95 z-40 overflow-y-auto"
          >
            <div className="px-6 pt-6 flex items-center justify-between">
              <div className="eyebrow">— Watching —</div>
              <button
                onClick={() => setShowWatching(false)}
                className="eyebrow text-accent hover:text-ink"
              >
                close ×
              </button>
            </div>
            <div className="max-w-2xl mx-auto px-6 py-10">
              {watching.length === 0 ? (
                <div className="text-center serif-it text-[20px] text-mute py-20">
                  Nothing being watched yet. Swipe right on a find.
                </div>
              ) : (
                <>
                <div className="flex justify-center mb-8">
                  <button
                    onClick={composeReceiptFromWatching}
                    className="serif-it text-[20px] pb-1 border-b border-ink hover:border-accent hover:text-accent transition-colors duration-300"
                  >
                    Compose receipt from watched →
                  </button>
                </div>
                <ul className="space-y-5">
                  {watching.map((w) => (
                    <li key={w.id} className="border-b border-rule pb-4">
                      <div className="flex items-baseline justify-between gap-4">
                        <div className="flex-1 min-w-0">
                          <div className="eyebrow num mb-1">
                            {w.merchant} · {w.location}
                          </div>
                          <h3 className="serif text-[20px] leading-tight">{w.title}</h3>
                          <div className="mt-2 flex items-center gap-3">
                            <a
                              href={w.externalUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="serif-it text-[14px] text-accent border-b border-accent hover:text-ink hover:border-ink transition-colors"
                            >
                              Open →
                            </a>
                            <button
                              onClick={() => removeWatching(w.id)}
                              className="eyebrow hover:text-ink"
                            >
                              remove
                            </button>
                          </div>
                        </div>
                        <div className="text-right num">
                          <div className="text-[12px] text-mute line-through">
                            {formatMoney(w.originalPrice, w.currency)}
                          </div>
                          <div className="serif text-[24px] leading-none">
                            {formatMoney(w.discountedPrice, w.currency)}
                          </div>
                          <div className="eyebrow text-accent mt-1">
                            −{w.percentOff}%
                          </div>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
                </>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function DiscountFront({ card }: { card: DiscountCard }) {
  const expiry = formatExpiry(card.expiresAt);
  const merchantHost = merchantOf(card.externalUrl) ?? card.merchant;
  // If the remote image fails to load — or the image-verifier flagged it
  // as not depicting the actual offer and blanked the URL — drop to the
  // editorial typographic placeholder rather than render a broken image
  // or the wrong photo entirely.
  const [imgFailed, setImgFailed] = useState(false);
  const showPlaceholder = imgFailed || !card.imageUrl;
  return (
    <div className="absolute inset-0 flex flex-col">
      <div className="relative h-[52%] overflow-hidden bg-rule">
        {showPlaceholder ? (
          <div className="w-full h-full bg-card paper-noise flex flex-col items-center justify-center px-8 text-center">
            <div className="eyebrow text-mute mb-3">— {card.category} —</div>
            <div className="serif-it text-[24px] leading-tight text-ink/55 line-clamp-3">
              {card.title}
            </div>
            <div className="mt-4 h-px w-12 bg-accent/60" />
            <div className="eyebrow text-mute num mt-3">{card.location}</div>
          </div>
        ) : (
          <img
            src={card.imageUrl}
            alt={card.title}
            draggable={false}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover select-none"
          />
        )}
        {/* corner badge */}
        <div className="absolute top-3 left-3">
          <div className="bg-accent text-paper px-2 py-1 serif text-[18px] leading-none num">
            −{card.percentOff}%
          </div>
        </div>
        {(expiry || card.scarcity) && (
          <div className="absolute top-3 right-3 text-right">
            {card.scarcity && (
              <div className="bg-paper/95 text-ink px-2 py-1 eyebrow num mb-1">
                {card.scarcity}
              </div>
            )}
            {expiry && (
              <div className="bg-ink/85 text-paper px-2 py-1 eyebrow num">
                {expiry}
              </div>
            )}
          </div>
        )}
      </div>
      <div className="flex-1 px-6 py-5 flex flex-col">
        <div className="flex items-center justify-between mb-2">
          <div className="eyebrow">
            {card.category} · {card.scope}
          </div>
          <div className="eyebrow num">{card.merchant}</div>
        </div>
        <h2 className="serif text-[26px] leading-[1.1] mb-1 line-clamp-2">
          {card.title}
        </h2>
        <p className="text-[13px] text-ink/70 leading-snug line-clamp-2">
          {card.description}
        </p>
        <div className="mt-auto flex items-end justify-between">
          <div className="num">
            <div className="text-[13px] text-mute line-through leading-none">
              {formatMoney(card.originalPrice, card.currency)}
            </div>
            <div className="serif text-[40px] leading-none mt-1">
              {formatMoney(card.discountedPrice, card.currency)}
            </div>
            <div className="eyebrow mt-1">{card.location}</div>
          </div>
          <a
            href={card.externalUrl}
            target="_blank"
            rel="noopener noreferrer"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            className="serif-it text-[16px] text-accent border-b border-accent hover:text-ink hover:border-ink transition-colors duration-300 mb-1"
          >
            Open at {merchantHost} →
          </a>
        </div>
      </div>
    </div>
  );
}
