import { useEffect, useState } from "react";
import { Link, useRoute } from "wouter";
import ReceiptView, { type ReceiptViewItem } from "../components/ReceiptView";

type Loaded = {
  slug: string;
  items: ReceiptViewItem[];
  subtotal: number;
  remainder: number;
  currency: string;
  narrative: string;
  createdAt: string;
};

export default function SharedReceipt() {
  const [, params] = useRoute("/r/:slug");
  const slug = params?.slug ?? "";
  const [data, setData] = useState<Loaded | null>(null);
  const [errored, setErrored] = useState(false);

  useEffect(() => {
    if (!slug) return;
    let cancelled = false;
    fetch(`/api/receipts/${encodeURIComponent(slug)}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.json();
      })
      .then((j) => {
        if (cancelled) return;
        setData(j as Loaded);
      })
      .catch(() => {
        if (cancelled) return;
        setErrored(true);
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  // og: image is set on a per-page basis. We mutate document.head directly
  // because we don't have a server-rendered HTML shell here.
  useEffect(() => {
    if (!slug) return;
    const ogUrl = `${window.location.origin}/api/receipts/${encodeURIComponent(slug)}/og.svg`;
    const shareUrl = `${window.location.origin}/r/${encodeURIComponent(slug)}`;
    const tags: Array<[string, string, string]> = [
      ["property", "og:title", "A receipt for a day worth keeping"],
      ["property", "og:description", "Composed on SPLURGE — make your own."],
      ["property", "og:image", ogUrl],
      ["property", "og:url", shareUrl],
      ["property", "og:type", "website"],
      ["name", "twitter:card", "summary_large_image"],
      ["name", "twitter:title", "A receipt for a day worth keeping"],
      ["name", "twitter:description", "Composed on SPLURGE — make your own."],
      ["name", "twitter:image", ogUrl],
    ];
    // Track previous content so we can restore index.html's defaults on unmount.
    const restorers: Array<() => void> = [];
    tags.forEach(([attr, key, val]) => {
      const selector = `meta[${attr}="${key}"]`;
      const existing = document.head.querySelector<HTMLMetaElement>(selector);
      if (existing) {
        const prev = existing.getAttribute("content") ?? "";
        existing.setAttribute("content", val);
        restorers.push(() => existing.setAttribute("content", prev));
      } else {
        const el = document.createElement("meta");
        el.setAttribute(attr, key);
        el.setAttribute("content", val);
        document.head.appendChild(el);
        restorers.push(() => el.remove());
      }
    });
    const prevTitle = document.title;
    document.title = "SPLURGE — a shared receipt";
    return () => {
      restorers.forEach((fn) => fn());
      document.title = prevTitle;
    };
  }, [slug]);

  if (errored) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center px-6">
        <div className="eyebrow text-mute mb-6">— Not found —</div>
        <h1 className="serif text-[34px] leading-[1.05] text-ink text-center mb-6">
          This receipt has slipped away.
        </h1>
        <Link
          href="/"
          className="serif-it text-[18px] border-b border-ink hover:border-accent hover:text-accent"
        >
          Make your own →
        </Link>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="eyebrow text-mute">— Unsealing —</div>
      </div>
    );
  }

  const date = new Date(data.createdAt).toLocaleDateString("en-AU", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  return (
    <div className="min-h-screen w-full paper-noise relative">
      <div className="px-6 pt-6 flex items-center justify-between">
        <div className="eyebrow text-mute">SHARED RECEIPT</div>
        <div className="eyebrow">SPLURGE</div>
        <Link href="/" className="eyebrow text-accent hover:text-ink">
          Make your own →
        </Link>
      </div>

      <div className="px-4 sm:px-6 py-10 flex justify-center">
        <ReceiptView
          items={data.items}
          subtotal={data.subtotal}
          remainder={data.remainder}
          currency={data.currency}
          narrative={data.narrative}
          date={date}
          animateReveal
        />
      </div>

      <div className="px-6 pb-10 flex justify-center">
        <Link
          href="/"
          className="serif-it text-[18px] border-b border-ink hover:border-accent hover:text-accent transition-colors duration-300"
        >
          Compose a receipt of your own
        </Link>
      </div>
    </div>
  );
}
