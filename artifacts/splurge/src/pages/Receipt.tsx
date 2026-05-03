import { useRef, useState } from "react";
import { useLocation } from "wouter";
import { motion } from "framer-motion";
import { toPng } from "html-to-image";
import { useStore, formatMoney, formatVerified, isLive, isStale, merchantOf } from "../store";

export default function Receipt() {
  const [, setLocation] = useLocation();
  const receipt = useStore((s) => s.receipt);
  const reset = useStore((s) => s.reset);
  const ref = useRef<HTMLDivElement | null>(null);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [exporting, setExporting] = useState(false);

  if (!receipt) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <button
          onClick={() => setLocation("/")}
          className="serif-it text-[20px] border-b border-ink hover:border-accent hover:text-accent"
        >
          Begin →
        </button>
      </div>
    );
  }

  const date = new Date().toLocaleDateString("en-AU", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  const save = async () => {
    if (!ref.current) return;
    setSaveStatus("saving");
    setExporting(true);
    try {
      if (document.fonts && "ready" in document.fonts) {
        await document.fonts.ready;
      }
      // give react one frame to apply the exporting class so links render flat
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      // Run twice — first pass primes images/fonts, second captures cleanly.
      await toPng(ref.current, {
        cacheBust: true,
        pixelRatio: 2,
        backgroundColor: "#F4F1EB",
      });
      const dataUrl = await toPng(ref.current, {
        cacheBust: true,
        pixelRatio: 2,
        backgroundColor: "#F4F1EB",
      });
      const link = document.createElement("a");
      link.download = `splurge-receipt-${Date.now()}.png`;
      link.href = dataUrl;
      link.click();
      setSaveStatus("saved");
      setTimeout(() => setSaveStatus("idle"), 2400);
    } catch (e) {
      console.error(e);
      setSaveStatus("error");
      setTimeout(() => setSaveStatus("idle"), 2400);
    } finally {
      setExporting(false);
    }
  };

  const liveCount = receipt.items.filter((i) => isLive(i.priceSource, i.lastVerifiedAt)).length;
  const latestVerified = receipt.items
    .map((i) => (i.lastVerifiedAt ? Date.parse(i.lastVerifiedAt) : 0))
    .reduce((a, b) => Math.max(a, b), 0);
  const latestVerifiedLabel = latestVerified
    ? formatVerified(new Date(latestVerified).toISOString())
    : null;

  const beginAgain = () => {
    reset();
    setLocation("/");
  };

  return (
    <div className="min-h-screen w-full paper-noise relative">
      <div className="px-6 pt-6 flex items-center justify-between">
        <button onClick={beginAgain} className="eyebrow hover:text-ink">
          ← Begin again
        </button>
        <div className="eyebrow">SPLURGE / RECEIPT</div>
        <button onClick={save} className="eyebrow text-accent hover:text-ink">
          {saveStatus === "saving"
            ? "Saving…"
            : saveStatus === "saved"
              ? "Saved ✓"
              : saveStatus === "error"
                ? "Try again →"
                : "Save as image →"}
        </button>
      </div>

      <div className="px-4 sm:px-6 py-10 flex justify-center">
        <motion.div
          ref={ref}
          initial={{ opacity: 0, y: 8 }}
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
          <div className="text-center mb-10">
            <div className="text-[12px] text-mute num">{date}</div>
          </div>

          <div className="border-t border-rule-strong border-dashed mb-6" />

          <div className="space-y-3 mb-8">
            {receipt.items.map((it) => {
              const verified = formatVerified(it.lastVerifiedAt);
              const live = isLive(it.priceSource, it.lastVerifiedAt);
              const stale = isStale(it.priceSource, it.lastVerifiedAt);
              const merchant = merchantOf(it.externalUrl);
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
              return (
                <div key={it.id}>
                  <div className="leader text-[14px]">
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
                    <span className="leader-fill" />
                    <span className="serif text-[18px] num whitespace-nowrap pl-1">
                      {formatMoney(it.price, it.currency)}
                    </span>
                  </div>
                  {captionParts.length > 0 && (
                    <div className="text-[10px] text-mute pl-0.5 mt-0.5 num tracking-wider uppercase">
                      {captionParts.join(" · ")}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="border-t border-rule-strong border-dashed mb-4" />

          <div className="leader text-[14px] mb-2">
            <span className="eyebrow">Subtotal</span>
            <span className="leader-fill" />
            <span className="serif text-[22px] num">
              {formatMoney(receipt.subtotal, receipt.currency)}
            </span>
          </div>
          <div className="leader text-[14px] mb-10">
            <span className="eyebrow">Remainder</span>
            <span className="leader-fill" />
            <span className="serif text-[22px] num text-mute">
              {formatMoney(receipt.remainder, receipt.currency)}
            </span>
          </div>

          <div className="border-t border-rule-strong border-dashed mb-8" />

          <p className="serif-it text-[19px] leading-snug text-ink/85 text-center mb-12">
            “{receipt.narrative}”
          </p>

          <div className="relative flex items-center justify-center mt-4 mb-2">
            <div
              className="border-[3px] border-accent text-accent serif-it text-[28px] tracking-wide px-6 py-1 -rotate-[8deg] select-none"
              style={{ letterSpacing: "0.06em" }}
            >
              WELL SPENT
            </div>
          </div>

          <div className="text-center mt-10">
            <div className="eyebrow num">
              {receipt.items.length} ITEMS · COMPOSED BY SPLURGE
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
      </div>

      <div className="px-6 pb-10 flex justify-center gap-8">
        <button
          onClick={save}
          className="serif-it text-[18px] border-b border-ink hover:border-accent hover:text-accent transition-colors duration-300"
        >
          Save as image
        </button>
        <button
          onClick={beginAgain}
          className="serif-it text-[18px] text-mute hover:text-ink border-b border-rule hover:border-ink transition-colors duration-300"
        >
          Begin again
        </button>
      </div>
    </div>
  );
}
