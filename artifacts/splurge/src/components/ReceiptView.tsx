import { useEffect, useMemo, useRef } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { formatMoney, formatVerified, isLive, isStale, merchantOf } from "../store";
import { playSound } from "../lib/sound";

export type ReceiptViewItem = {
  id: number | string;
  title: string;
  price: number;
  currency: string;
  category?: string;
  location?: string | null;
  externalUrl?: string | null;
  priceSource?: string | null;
  lastVerifiedAt?: string | null;
};

type Props = {
  items: ReceiptViewItem[];
  subtotal: number;
  remainder: number;
  currency: string;
  narrative: string;
  date?: string;
  animateReveal?: boolean;
  exporting?: boolean;
  innerRef?: React.RefObject<HTMLDivElement | null>;
};

const ROW_DELAY = 0.09;

export default function ReceiptView({
  items,
  subtotal,
  remainder,
  currency,
  narrative,
  date,
  animateReveal = true,
  exporting = false,
  innerRef,
}: Props) {
  const prefersReducedMotion = useReducedMotion() ?? false;
  const reveal = animateReveal && !prefersReducedMotion && !exporting;

  const liveCount = useMemo(
    () =>
      items.filter((i) => isLive(i.priceSource ?? undefined, i.lastVerifiedAt ?? undefined))
        .length,
    [items],
  );
  const latestVerified = useMemo(() => {
    const t = items
      .map((i) => (i.lastVerifiedAt ? Date.parse(i.lastVerifiedAt) : 0))
      .reduce((a, b) => Math.max(a, b), 0);
    return t ? new Date(t).toISOString() : null;
  }, [items]);
  const latestVerifiedLabel = latestVerified ? formatVerified(latestVerified) : null;

  // Schedule print-row sounds in lockstep with the visual stagger.
  // Doing it here (single useEffect) keeps the sound off the public
  // /r/:slug page until the visitor's first interaction unlocks audio,
  // and keeps Framer's per-row onAnimationStart from double-firing
  // when React re-renders during transitions.
  const ranRef = useRef(false);
  useEffect(() => {
    if (!reveal) return;
    if (ranRef.current) return;
    ranRef.current = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    items.forEach((_, i) => {
      timers.push(
        setTimeout(() => {
          // playSound is module-level — no React-state race; internally
          // gated by pref / prefers-reduced-motion / autoplay policy, so
          // it stays silent on the public /r/:slug page until the visitor
          // interacts.
          playSound("print");
        }, Math.round(i * ROW_DELAY * 1000) + 80),
      );
    });
    return () => {
      timers.forEach(clearTimeout);
    };
  }, [reveal, items]);

  const stampDelay = items.length * ROW_DELAY + 0.25;

  return (
    <motion.div
      ref={innerRef}
      initial={reveal ? { opacity: 0, y: 8 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.7, ease: [0.32, 0.72, 0, 1] }}
      className="relative w-full max-w-[560px] bg-card px-8 sm:px-12 py-12"
      style={{
        boxShadow:
          "0 1px 2px rgba(26,24,20,0.04), 0 24px 60px rgba(26,24,20,0.10)",
      }}
    >
      <div className="text-center mb-1">
        <div className="eyebrow">SPLURGE — A RECORD OF GOOD DECISIONS</div>
      </div>
      {date && (
        <div className="text-center mb-10">
          <div className="text-[12px] text-mute num">{date}</div>
        </div>
      )}

      <div className="border-t border-rule-strong border-dashed mb-6" />

      <div className="space-y-3 mb-8">
        {items.map((it, idx) => {
          const verified = formatVerified(it.lastVerifiedAt ?? undefined);
          const live = isLive(it.priceSource ?? undefined, it.lastVerifiedAt ?? undefined);
          const stale = isStale(it.priceSource ?? undefined, it.lastVerifiedAt ?? undefined);
          const merchant = merchantOf(it.externalUrl ?? undefined);
          const titleClass =
            "serif text-[18px] leading-tight pr-1 max-w-[70%]" +
            (it.externalUrl && !exporting
              ? " text-ink hover:text-accent hover:underline underline-offset-4 decoration-accent transition-colors duration-200"
              : "");
          const freshnessLabel = live && verified
            ? `Live · ${verified}`
            : stale && verified
              ? `Last verified · ${verified}`
              : null;
          const captionParts = [freshnessLabel, merchant].filter(Boolean) as string[];
          const delay = reveal ? idx * ROW_DELAY : 0;
          return (
            <motion.div
              key={it.id}
              initial={reveal ? { opacity: 0, y: 6 } : false}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.32, ease: [0.32, 0.72, 0, 1], delay }}
            >
              <div className="leader text-[14px] relative">
                {it.externalUrl && !exporting ? (
                  <a
                    href={it.externalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={titleClass}
                  >
                    {it.title}
                  </a>
                ) : (
                  <span className={titleClass}>{it.title}</span>
                )}
                <motion.span
                  className="leader-fill origin-left"
                  initial={reveal ? { scaleX: 0 } : false}
                  animate={{ scaleX: 1 }}
                  transition={{
                    duration: 0.36,
                    ease: [0.32, 0.72, 0, 1],
                    delay: delay + 0.08,
                  }}
                />
                <motion.span
                  className="serif text-[18px] num whitespace-nowrap pl-1"
                  initial={reveal ? { opacity: 0 } : false}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.2, delay: delay + 0.18 }}
                >
                  {formatMoney(it.price, it.currency)}
                </motion.span>
              </div>
              {captionParts.length > 0 && (
                <div className="text-[10px] text-mute pl-0.5 mt-0.5 num tracking-wider uppercase">
                  {captionParts.join(" · ")}
                </div>
              )}
            </motion.div>
          );
        })}
      </div>

      <div className="border-t border-rule-strong border-dashed mb-4" />

      <div className="leader text-[14px] mb-2">
        <span className="eyebrow">Subtotal</span>
        <span className="leader-fill" />
        <span className="serif text-[22px] num">
          {formatMoney(subtotal, currency)}
        </span>
      </div>
      <div className="leader text-[14px] mb-10">
        <span className="eyebrow">Remainder</span>
        <span className="leader-fill" />
        <span className="serif text-[22px] num text-mute">
          {formatMoney(remainder, currency)}
        </span>
      </div>

      <div className="border-t border-rule-strong border-dashed mb-8" />

      <p className="serif-it text-[19px] leading-snug text-ink/85 text-center mb-12">
        “{narrative}”
      </p>

      <div className="relative flex items-center justify-center mt-4 mb-2">
        <motion.div
          initial={reveal ? { opacity: 0, scale: 0.9, rotate: -18 } : false}
          animate={{ opacity: 1, scale: 1, rotate: -8 }}
          transition={{
            duration: 0.5,
            delay: reveal ? stampDelay : 0,
            ease: [0.34, 1.56, 0.64, 1],
          }}
          className="border-[3px] border-accent text-accent serif-it text-[28px] tracking-wide px-6 py-1 select-none"
          style={{ letterSpacing: "0.06em" }}
        >
          WELL SPENT
        </motion.div>
      </div>

      <div className="text-center mt-10">
        <div className="eyebrow num">
          {items.length} ITEMS · COMPOSED BY SPLURGE
        </div>
        {latestVerifiedLabel && (
          <div className="text-[10px] text-mute num mt-1 tracking-wider uppercase">
            {liveCount > 0
              ? `${liveCount} live price${liveCount === 1 ? "" : "s"} · last verified ${latestVerifiedLabel}`
              : `Last verified ${latestVerifiedLabel}`}
          </div>
        )}
      </div>
    </motion.div>
  );
}
