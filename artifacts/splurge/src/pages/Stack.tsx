import { useState, useEffect, useMemo, useRef } from "react";
import { useLocation } from "wouter";
import { motion, useMotionValue, useTransform, animate, AnimatePresence } from "framer-motion";
import { useGetStack } from "@workspace/api-client-react";
import type { Item } from "@workspace/api-client-react";
import { useStore, normalizedVibe, formatMoney, formatVerified, isLive, isStale, merchantOf } from "../store";
import { useSound } from "../lib/sound";
import SoundToggle from "../components/SoundToggle";

const SHUFFLE_LABELS = [
  "— A different kind of want —",
  "— Pivot —",
  "— Off-script —",
  "— A small interruption —",
  "— Reconsider —",
];

export default function StackPage() {
  const [, setLocation] = useLocation();
  const budget = useStore((s) => s.budget);
  const scope = useStore((s) => s.scope);
  const category = useStore((s) => s.category);
  const vibe = useStore((s) => s.vibe);
  const vibeCount = useStore((s) => s.vibeCount);
  const rightSwiped = useStore((s) => s.rightSwiped);
  const pushRight = useStore((s) => s.pushRight);
  const reset = useStore((s) => s.reset);

  const stackMutation = useGetStack();
  const [deck, setDeck] = useState<Item[]>([]);
  const seenIdsRef = useRef<Set<number>>(new Set());
  const reqSeqRef = useRef(0);
  // Refill is gated on this ref rather than `stackMutation.isPending`
  // so a slow fetch can't get re-fired by an unrelated re-render
  // before isPending has flipped true on the next tick.
  const refillInFlightRef = useRef(false);
  const [, setSwipeCount] = useState(0);
  const [showShuffle, setShowShuffle] = useState(false);
  const [shuffleIdx, setShuffleIdx] = useState(0);
  const [flipped, setFlipped] = useState(false);

  const committed = useMemo(() => {
    return deck
      .filter((d) => rightSwiped.includes(d.id))
      .reduce((s, d) => s + d.price, 0);
  }, [deck, rightSwiped]);

  const remaining = Math.max(0, budget - committed);
  const fetchedRef = useRef(false);

  // Initial fetch
  useEffect(() => {
    if (fetchedRef.current) return;
    fetchedRef.current = true;
    if (budget <= 0) {
      setLocation("/");
      return;
    }
    const norm = normalizedVibe(vibe, vibeCount);
    const seq = ++reqSeqRef.current;
    stackMutation.mutate(
      { data: { budget, remaining: budget, scope, category, vibe: norm, limit: 40 } },
      {
        onSuccess: (items) => {
          if (seq !== reqSeqRef.current) return;
          const fresh: Item[] = [];
          for (const it of items) {
            if (!seenIdsRef.current.has(it.id)) {
              seenIdsRef.current.add(it.id);
              fresh.push(it);
            }
          }
          setDeck(fresh);
        },
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Refill when running low
  const top = deck[0];
  useEffect(() => {
    if (deck.length > 4 || deck.length === 0) return;
    if (refillInFlightRef.current) return;
    refillInFlightRef.current = true;
    const norm = normalizedVibe(vibe, vibeCount);
    const seq = ++reqSeqRef.current;
    const exclude = Array.from(seenIdsRef.current);
    stackMutation.mutate(
      {
        data: {
          budget,
          remaining,
          scope,
          category,
          vibe: norm,
          excludeIds: exclude,
          limit: 30,
        },
      },
      {
        onSuccess: (items) => {
          if (seq !== reqSeqRef.current) return;
          const newOnes: Item[] = [];
          for (const it of items) {
            if (!seenIdsRef.current.has(it.id)) {
              seenIdsRef.current.add(it.id);
              newOnes.push(it);
            }
          }
          if (newOnes.length > 0) setDeck((d) => [...d, ...newOnes]);
        },
        onSettled: () => {
          refillInFlightRef.current = false;
        },
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deck.length, remaining]);

  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const rotate = useTransform(x, [-300, 0, 300], [-18, 0, 18]);
  const yesGlow = useTransform(x, [0, 180], [0, 1]);
  const noFade = useTransform(x, [-180, 0], [1, 0]);
  const upHint = useTransform(y, [-150, 0], [1, 0]);

  const playSound = useSound();
  const consume = (kept: boolean) => {
    playSound("swipe");
    if (top && kept) pushRight(top.id);
    setDeck((d) => d.slice(1));
    setFlipped(false);
    x.set(0);
    y.set(0);
    setSwipeCount((c) => {
      const next = c + 1;
      if (next % 5 === 0) {
        setShuffleIdx((i) => (i + 1) % SHUFFLE_LABELS.length);
        setShowShuffle(true);
        setTimeout(() => setShowShuffle(false), 1400);
      }
      return next;
    });
  };

  const onDragEnd = (
    _e: unknown,
    info: { offset: { x: number; y: number } },
  ) => {
    if (info.offset.y < -120 && Math.abs(info.offset.x) < 80) {
      animate(y, 0, { duration: 0.4, ease: [0.32, 0.72, 0, 1] });
      setFlipped((f) => !f);
      return;
    }
    if (info.offset.x > 120) {
      animate(x, 800, { duration: 0.45, ease: [0.32, 0.72, 0, 1] }).then(() =>
        consume(true),
      );
    } else if (info.offset.x < -120) {
      animate(x, -800, { duration: 0.45, ease: [0.32, 0.72, 0, 1] }).then(() =>
        consume(false),
      );
    } else {
      animate(x, 0, { duration: 0.4, ease: [0.32, 0.72, 0, 1] });
      animate(y, 0, { duration: 0.4, ease: [0.32, 0.72, 0, 1] });
    }
  };

  if (budget <= 0) return null;

  const canSpend = rightSwiped.length >= 3;

  return (
    <div className="relative min-h-screen w-full overflow-hidden paper-noise">
      {/* header */}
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
        <div className="eyebrow">SPLURGE / THE STACK</div>
        <div className="flex items-center gap-4">
          <SoundToggle />
          <div className="eyebrow num">{rightSwiped.length} kept</div>
        </div>
      </div>

      {/* card */}
      <div className="absolute inset-0 flex items-center justify-center px-6 pt-20 pb-32">
        <div className="relative w-full max-w-[440px] aspect-[3/4.4]">
          {/* peek of next card */}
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
                onDoubleClick={() => setFlipped((f) => !f)}
                aria-label={top.title}
              >
                {!flipped ? (
                  <CardFront item={top} />
                ) : (
                  <CardBack item={top} />
                )}

                {/* yes glow */}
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
                <motion.div
                  style={{ opacity: upHint }}
                  className="absolute inset-0 pointer-events-none flex items-center justify-center"
                >
                  <div className="eyebrow text-ink/70">— flip —</div>
                </motion.div>
              </motion.div>
            ) : (
              <div className="absolute inset-0 flex items-center justify-center">
                <div className="serif-it text-[22px] text-mute">
                  Composing more…
                </div>
              </div>
            )}
          </AnimatePresence>

          {/* shuffle banner */}
          <AnimatePresence>
            {showShuffle && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.5 }}
                className="absolute -top-10 left-0 right-0 text-center serif-it text-[16px] text-accent"
              >
                {SHUFFLE_LABELS[shuffleIdx]}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* footer ledger */}
      <div className="absolute bottom-0 left-0 right-0 px-6 pb-6 pt-3">
        <div className="max-w-[520px] mx-auto">
          <div className="flex items-baseline justify-between mb-2 num">
            <span className="eyebrow">
              {rightSwiped.length} kept · {formatMoney(committed)} of {formatMoney(budget)}
            </span>
            <span className="eyebrow">{formatMoney(remaining)} left</span>
          </div>
          <div className="relative h-px bg-rule">
            <motion.div
              className="absolute left-0 top-0 h-px bg-ink"
              initial={false}
              animate={{ width: `${budget > 0 ? Math.min(100, (committed / budget) * 100) : 0}%` }}
              transition={{ duration: 0.6, ease: [0.32, 0.72, 0, 1] }}
            />
          </div>
          <div className="mt-4 flex items-center justify-between">
            <button
              onClick={() => consume(false)}
              className="eyebrow hover:text-ink"
              disabled={!top}
            >
              ← pass
            </button>
            <motion.button
              onClick={() => canSpend && setLocation("/spend")}
              animate={{ opacity: canSpend ? 1 : 0.2 }}
              transition={{ duration: 0.4 }}
              className="serif-it text-[18px] pb-0.5 border-b border-ink hover:border-accent hover:text-accent transition-colors duration-300"
            >
              Spend it →
            </motion.button>
            <button
              onClick={() => consume(true)}
              className="eyebrow text-accent"
              disabled={!top}
            >
              keep →
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function FreshnessLabel({ item }: { item: Item }) {
  const verified = formatVerified(item.lastVerifiedAt);
  if (isLive(item.priceSource, item.lastVerifiedAt) && verified) {
    return (
      <div className="eyebrow text-accent num">LIVE PRICE · {verified}</div>
    );
  }
  if (isStale(item.priceSource, item.lastVerifiedAt) && verified) {
    return <div className="eyebrow text-mute num">Last verified · {verified}</div>;
  }
  return null;
}

function CardFront({ item }: { item: Item }) {
  const [imgFailed, setImgFailed] = useState(false);
  const showPlaceholder = imgFailed || !item.imageUrl;
  return (
    <div className="absolute inset-0 flex flex-col">
      <div className="relative h-[58%] overflow-hidden bg-card paper-noise">
        {showPlaceholder ? (
          <TypographicPlaceholder item={item} />
        ) : (
          <img
            src={item.imageUrl}
            alt={item.title}
            draggable={false}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover select-none"
          />
        )}
      </div>
      <div className="flex-1 px-6 py-5 flex flex-col">
        <div className="flex items-center justify-between mb-2 min-h-[14px]">
          <div className="eyebrow">{item.category} · {item.scope}</div>
          <FreshnessLabel item={item} />
        </div>
        <h2 className="serif text-[28px] leading-[1.1] mb-2 line-clamp-2">{item.title}</h2>
        <p className="text-[13px] text-ink/70 leading-snug line-clamp-2">{item.description}</p>
        <div className="mt-auto flex items-end justify-between">
          <div className="eyebrow">{item.location}</div>
          <div className="text-right num">
            <div className="eyebrow leading-none mb-1">{item.currency}</div>
            <div className="serif text-[44px] leading-none">{formatMoney(item.price, item.currency)}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function TypographicPlaceholder({ item }: { item: Item }) {
  // Editorial fallback used when an item has no imageUrl, or when the
  // remote image fails to load. The card stays in the SPLURGE
  // aesthetic (paper, serif italics, accent rule) instead of dropping
  // to a flat coloured rectangle.
  return (
    <div className="w-full h-full flex flex-col items-center justify-center px-8 text-center">
      <div className="eyebrow text-mute mb-3">— {item.category} —</div>
      <div className="serif-it text-[26px] leading-tight text-ink/55 line-clamp-3">
        {item.title}
      </div>
      <div className="mt-4 h-px w-12 bg-accent/60" />
      <div className="eyebrow text-mute num mt-3">{item.location || item.scope}</div>
    </div>
  );
}

function CardBack({ item }: { item: Item }) {
  const merchant = merchantOf(item.externalUrl);
  return (
    <div className="absolute inset-0 px-7 py-8 flex flex-col bg-card">
      <div className="eyebrow mb-6">— Why it matched —</div>
      <p className="serif-it text-[26px] leading-snug text-ink/90 mb-3">
        {item.whyItMatched ?? "A close read of what you said yes to."}
      </p>
      {item.externalUrl && (
        <a
          href={item.externalUrl}
          target="_blank"
          rel="noopener noreferrer"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          className="serif-it text-[18px] text-accent border-b border-accent self-start hover:text-ink hover:border-ink transition-colors duration-300 mb-6"
        >
          {merchant ? `View at ${merchant} →` : "View →"}
        </a>
      )}
      <div className="text-[13px] text-ink/70 leading-relaxed">
        {item.description}
      </div>
      <div className="mt-auto pt-6 border-t border-rule flex items-end justify-between num">
        <div>
          <div className="eyebrow mb-1">{item.location}</div>
          <FreshnessLabel item={item} />
        </div>
        <div className="serif text-[36px] leading-none">{formatMoney(item.price, item.currency)}</div>
      </div>
    </div>
  );
}
