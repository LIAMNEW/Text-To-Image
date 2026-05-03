import { useRef, useState } from "react";
import { useLocation } from "wouter";
import { toPng } from "html-to-image";
import { useShareReceipt } from "@workspace/api-client-react";
import { useStore } from "../store";
import ReceiptView from "../components/ReceiptView";
import SoundToggle from "../components/SoundToggle";

export default function Receipt() {
  const [, setLocation] = useLocation();
  const receipt = useStore((s) => s.receipt);
  const reset = useStore((s) => s.reset);
  const ref = useRef<HTMLDivElement | null>(null);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [shareStatus, setShareStatus] = useState<"idle" | "minting" | "copied" | "error">("idle");
  const [exporting, setExporting] = useState(false);
  const share = useShareReceipt();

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
      await new Promise((r) => requestAnimationFrame(() => r(null)));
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

  const onShare = async () => {
    if (shareStatus === "minting") return;
    setShareStatus("minting");
    try {
      const data = await share.mutateAsync({
        data: {
          items: receipt.items.map((i) => ({
            id: i.id,
            title: i.title,
            price: i.price,
            currency: i.currency,
            category: i.category,
            location: i.location ?? null,
            externalUrl: i.externalUrl ?? null,
            priceSource: i.priceSource ?? null,
            lastVerifiedAt: i.lastVerifiedAt ?? null,
          })),
          subtotal: receipt.subtotal,
          remainder: receipt.remainder,
          currency: receipt.currency,
          narrative: receipt.narrative,
        },
      });
      const url = `${window.location.origin}/r/${data.slug}`;
      try {
        await navigator.clipboard.writeText(url);
      } catch {
        // Clipboard may be unavailable on insecure origins; fall back to a
        // visible prompt so the user can copy by hand.
        window.prompt("Copy your share link:", url);
      }
      setShareStatus("copied");
      setTimeout(() => setShareStatus("idle"), 2800);
    } catch (e) {
      console.error(e);
      setShareStatus("error");
      setTimeout(() => setShareStatus("idle"), 2800);
    }
  };

  const beginAgain = () => {
    reset();
    setLocation("/");
  };

  const shareLabel =
    shareStatus === "minting"
      ? "Sharing…"
      : shareStatus === "copied"
        ? "Link copied ✓"
        : shareStatus === "error"
          ? "Try again →"
          : "Share →";

  const saveLabel =
    saveStatus === "saving"
      ? "Saving…"
      : saveStatus === "saved"
        ? "Saved ✓"
        : saveStatus === "error"
          ? "Try again →"
          : "Save as image →";

  return (
    <div className="min-h-screen w-full paper-noise relative">
      <div className="px-6 pt-6 flex items-center justify-between gap-4">
        <button onClick={beginAgain} className="eyebrow hover:text-ink">
          ← Begin again
        </button>
        <div className="flex items-center gap-6">
          <div className="eyebrow">SPLURGE / RECEIPT</div>
          <SoundToggle />
        </div>
        <div className="flex items-center gap-6">
          <button onClick={onShare} className="eyebrow text-accent hover:text-ink">
            {shareLabel}
          </button>
          <button onClick={save} className="eyebrow text-accent hover:text-ink">
            {saveLabel}
          </button>
        </div>
      </div>

      <div className="px-4 sm:px-6 py-10 flex justify-center">
        <ReceiptView
          innerRef={ref}
          items={receipt.items}
          subtotal={receipt.subtotal}
          remainder={receipt.remainder}
          currency={receipt.currency}
          narrative={receipt.narrative}
          date={date}
          animateReveal
          exporting={exporting}
        />
      </div>

      <div className="px-6 pb-10 flex justify-center gap-8">
        <button
          onClick={onShare}
          className="serif-it text-[18px] border-b border-ink hover:border-accent hover:text-accent transition-colors duration-300"
        >
          {shareStatus === "copied" ? "Link copied ✓" : "Share this receipt"}
        </button>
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
