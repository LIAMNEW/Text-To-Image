import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { motion, AnimatePresence } from "framer-motion";
import {
  useConciergeCompose,
  type ConciergeItem,
  type ConciergeMessage,
  type ConciergeRequest,
} from "@workspace/api-client-react";
import { useStore, formatMoney, merchantOf } from "../store";
import SoundToggle from "../components/SoundToggle";

type Turn = { role: "user" | "concierge"; content: string };

export default function Concierge() {
  const [, setLocation] = useLocation();
  const setReceipt = useStore((s) => s.setReceipt);
  const setConciergeKept = useStore((s) => s.setConciergeKept);
  const storeBudget = useStore((s) => s.budget);
  const storeScope = useStore((s) => s.scope);

  const [prompt, setPrompt] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [items, setItems] = useState<ConciergeItem[]>([]);
  const [latestNarrative, setLatestNarrative] = useState<string>("");
  const [latestSubtotal, setLatestSubtotal] = useState<number>(0);
  const [latestRemainder, setLatestRemainder] = useState<number>(0);
  const [latestBudget, setLatestBudget] = useState<number | null>(null);
  const [latestCurrency, setLatestCurrency] = useState<string>("AUD");
  const [revealCount, setRevealCount] = useState(0);
  const [follow, setFollow] = useState("");
  const [hasComposed, setHasComposed] = useState(false);
  const [composing, setComposing] = useState(false);
  const [followCount, setFollowCount] = useState(0);
  const FOLLOWUP_LIMIT = 2;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const followRef = useRef<HTMLInputElement | null>(null);
  const compose = useConciergeCompose();
  const [finalizing, setFinalizing] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 500);
    return () => clearTimeout(t);
  }, []);

  // Reveal items one by one. When streaming, items already arrive one at
  // a time from the server, so this gentle reveal is mostly a no-op (it
  // catches up nearly instantly). For the non-streaming fallback path it
  // restores the original staggered feel.
  useEffect(() => {
    if (revealCount >= items.length) return;
    const t = setTimeout(() => setRevealCount((c) => c + 1), 120);
    return () => clearTimeout(t);
  }, [revealCount, items.length]);

  const runFallback = (
    body: ConciergeRequest,
    nextTurns: Turn[],
    isFollowUp: boolean,
  ) => {
    compose.mutate(
      { data: body },
      {
        onSuccess: (data) => {
          setItems(data.items);
          setLatestNarrative(data.narrative || "");
          setLatestSubtotal(data.subtotal ?? 0);
          setLatestRemainder(data.remainder ?? 0);
          setLatestBudget(data.budget ?? null);
          setLatestCurrency(data.currency ?? "AUD");
          setRevealCount(0);
          setTurns([
            ...nextTurns,
            { role: "concierge", content: data.reply || data.narrative },
          ]);
          setHasComposed(true);
          setComposing(false);
          if (isFollowUp) setFollowCount((c) => c + 1);
          setTimeout(() => followRef.current?.focus(), 800);
        },
        onError: () => {
          setTurns([
            ...nextTurns,
            {
              role: "concierge",
              content:
                "The concierge has stepped away for a moment. Try once more — perhaps with a touch more detail.",
            },
          ]);
          setComposing(false);
        },
      },
    );
  };

  const sendCompose = async (userPrompt: string, isFollowUp = false) => {
    if (!userPrompt.trim()) return;
    setComposing(true);
    // Reset prior composition so streamed items don't visually merge with
    // the last turn's day. The previous list is still sent to the server
    // via `previousItems` so the model can revise rather than restart.
    const previousItemsForRequest = items;
    setItems([]);
    setRevealCount(0);
    setLatestNarrative("");
    setLatestSubtotal(0);
    setLatestRemainder(0);
    setLatestBudget(null);

    const newTurn: Turn = { role: "user", content: userPrompt.trim() };
    const nextTurns = [...turns, newTurn];
    setTurns(nextTurns);

    // history sent to backend includes prior turns BEFORE this user message
    const history: ConciergeMessage[] = turns.map((t) => ({
      role: t.role,
      content: t.content,
    }));

    // Allow follow-ups to explicitly override the Threshold budget by
    // mentioning a number ("stretch to $5k", "cap at 800"). When such
    // an override is present, prefer it over the store budget so the
    // server-side enforcer relaxes/tightens accordingly.
    const overrideBudget = parseBudgetOverride(userPrompt);
    const effectiveBudget =
      overrideBudget ?? (storeBudget > 0 ? storeBudget : null);

    const requestBody = {
      prompt: userPrompt.trim(),
      budget: effectiveBudget,
      scope: storeScope ?? null,
      currency: "AUD",
      history,
      previousItems: previousItemsForRequest,
    };

    let firstSignal = false;
    const markFirstSignal = () => {
      if (firstSignal) return;
      firstSignal = true;
      // Drop the "Composing..." dots the moment the model commits its
      // first piece — items and the reply itself are about to land.
      setComposing(false);
    };

    try {
      const ok = await streamCompose(requestBody, {
        onReply: (text) => {
          markFirstSignal();
          setTurns((prev) => {
            const last = prev[prev.length - 1];
            if (last && last.role === "concierge") {
              return [...prev.slice(0, -1), { role: "concierge", content: text }];
            }
            return [...prev, { role: "concierge", content: text }];
          });
        },
        onNarrative: (text) => {
          markFirstSignal();
          setLatestNarrative(text);
        },
        onItem: (item) => {
          markFirstSignal();
          setItems((prev) => {
            if (prev.some((p) => p.id === item.id)) return prev;
            return [...prev, item];
          });
          setRevealCount((c) => c + 1);
          setHasComposed(true);
        },
        onDone: (data) => {
          // Reconcile against the canonical, budget-enforced final list.
          setItems(data.items);
          setLatestNarrative(data.narrative || "");
          setLatestSubtotal(data.subtotal ?? 0);
          setLatestRemainder(data.remainder ?? 0);
          setLatestBudget(data.budget ?? null);
          setLatestCurrency(data.currency ?? "AUD");
          setRevealCount(data.items.length);
          setHasComposed(true);
          setTurns((prev) => {
            const reply = data.reply || data.narrative;
            const last = prev[prev.length - 1];
            if (last && last.role === "concierge") {
              return [...prev.slice(0, -1), { role: "concierge", content: reply }];
            }
            return [...prev, { role: "concierge", content: reply }];
          });
        },
      });
      if (ok) {
        setComposing(false);
        if (isFollowUp) setFollowCount((c) => c + 1);
        setTimeout(() => followRef.current?.focus(), 800);
        return;
      }
      // Stream produced nothing usable — fall back to the non-streaming
      // endpoint. Restore the prior items so the fallback's previousItems
      // payload matches what the user last saw.
      setItems(previousItemsForRequest);
      runFallback(requestBody, nextTurns, isFollowUp);
    } catch {
      setItems(previousItemsForRequest);
      runFallback(requestBody, nextTurns, isFollowUp);
    }
  };

  const onFirstSend = () => {
    if (composing) return;
    sendCompose(prompt);
    setPrompt("");
  };

  const onFollow = () => {
    if (composing || !follow.trim()) return;
    if (followCount >= FOLLOWUP_LIMIT) return;
    sendCompose(follow, true);
    setFollow("");
    // followCount is incremented in compose's onSuccess so a failed
    // follow-up doesn't burn one of the two allotted turns.
  };

  const composeReceipt = () => {
    if (items.length === 0 || finalizing) return;
    setFinalizing(true);

    // Concierge items are LLM-generated and not in the inventory DB, so
    // we synthesize the receipt directly. Use the server-computed
    // subtotal/remainder/budget so totals match the route response
    // exactly, the same way the standard stack receipt does.
    const subtotal =
      latestSubtotal || items.reduce((s, i) => s + i.price, 0);
    const remainder =
      latestBudget !== null && latestBudget > 0 ? latestRemainder : 0;
    const receipt = {
      items: items.map((it, idx) => ({
        id: -(idx + 1) - 1000,
        title: it.title,
        price: it.price,
        currency: it.currency,
        category: it.category,
        location: it.location,
        externalUrl: it.externalUrl ?? null,
        priceSource: "curated",
        lastVerifiedAt: null,
      })),
      subtotal,
      remainder,
      currency: latestCurrency || items[0]?.currency || "AUD",
      narrative:
        latestNarrative ||
        lastNarrative(turns) ||
        "A day composed by the Concierge.",
    };

    setConciergeKept(items);
    setReceipt(receipt);
    setTimeout(() => setLocation("/receipt"), 400);
  };

  return (
    <div className="relative min-h-screen w-full paper-noise overflow-hidden">
      {/* header */}
      <div className="absolute top-0 left-0 right-0 px-6 pt-6 flex items-center justify-between z-30">
        <button onClick={() => setLocation("/")} className="eyebrow hover:text-ink">
          ← Begin again
        </button>
        <div className="eyebrow">SPLURGE / THE CONCIERGE</div>
        <div className="flex items-center gap-4">
          <SoundToggle />
          <div className="eyebrow num">
            {items.length > 0 ? `${items.length} composed` : "—"}
          </div>
        </div>
      </div>

      <div className="min-h-screen w-full px-6 pt-24 pb-32 flex justify-center">
        <div className="w-full max-w-2xl">
          {!hasComposed && !composing && (
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.7, ease: [0.32, 0.72, 0, 1] }}
              className="pt-12"
            >
              <div className="eyebrow text-center mb-8">— Compose with the Concierge —</div>
              <h1 className="serif text-center text-[40px] sm:text-[56px] leading-[1.05] mb-6">
                Tell me what <span className="serif-it">you'd like</span>.
              </h1>
              <p className="serif-it text-center text-[18px] text-mute mb-12 max-w-lg mx-auto">
                A budget, a place, an occasion, a mood — in any combination, in your own words.
              </p>

              <div className="border-b border-rule-strong pb-3 mb-4">
                <input
                  ref={inputRef}
                  type="text"
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && onFirstSend()}
                  placeholder="$4k and a free Saturday in Lisbon"
                  className="serif text-[24px] sm:text-[28px] w-full text-center placeholder:text-rule-strong outline-none"
                  aria-label="Tell the concierge what you want"
                />
              </div>

              <div className="flex justify-center mt-10">
                <motion.button
                  onClick={onFirstSend}
                  disabled={!prompt.trim()}
                  animate={{ opacity: prompt.trim() ? 1 : 0.25 }}
                  transition={{ duration: 0.4 }}
                  className="serif-it text-[20px] tracking-wide pb-1 border-b border-ink hover:border-accent hover:text-accent transition-colors duration-400"
                >
                  Compose →
                </motion.button>
              </div>

              <div className="mt-16 text-center">
                <div className="eyebrow mb-3">— Or try —</div>
                <div className="flex flex-wrap justify-center gap-x-5 gap-y-2 max-w-lg mx-auto">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      onClick={() => setPrompt(s)}
                      className="serif-it text-[15px] text-mute hover:text-accent transition-colors duration-300"
                    >
                      "{s}"
                    </button>
                  ))}
                </div>
              </div>
            </motion.div>
          )}

          {(hasComposed || composing) && (
            <div className="space-y-10">
              {/* turns */}
              <div className="space-y-5">
                {turns.map((t, idx) => (
                  <motion.div
                    key={idx}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, ease: [0.32, 0.72, 0, 1] }}
                    className={
                      t.role === "user"
                        ? "text-right"
                        : "text-left border-l border-rule-strong pl-4"
                    }
                  >
                    {t.role === "user" ? (
                      <div className="inline-block max-w-[80%]">
                        <div className="eyebrow mb-1">You</div>
                        <div className="text-[16px] text-ink/85 leading-snug">
                          "{t.content}"
                        </div>
                      </div>
                    ) : (
                      <div>
                        <div className="eyebrow text-accent mb-1">— The Concierge</div>
                        <Typewriter text={t.content} />
                      </div>
                    )}
                  </motion.div>
                ))}

                {composing && (
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="border-l border-rule-strong pl-4"
                  >
                    <div className="eyebrow text-accent mb-1">— The Concierge</div>
                    <div className="serif-it text-[18px] text-mute">
                      Composing<TypingDots />
                    </div>
                  </motion.div>
                )}
              </div>

              {/* empty result (e.g. budget too tight) — keep follow-ups active */}
              {hasComposed && !composing && items.length === 0 && (
                <div className="border-t border-rule pt-8 space-y-6">
                  <div className="eyebrow">— Nothing fit the brief —</div>
                  <p className="serif-it text-[18px] text-ink/80 leading-snug">
                    The composition came back empty — likely the budget is
                    tight against the request. Raise the budget or narrow the
                    brief, and the concierge will try again.
                  </p>
                  {followCount < FOLLOWUP_LIMIT && (
                    <div className="border-t border-rule pt-6">
                      <div className="eyebrow mb-3">
                        — Adjust the brief ({FOLLOWUP_LIMIT - followCount} left) —
                      </div>
                      <div className="flex items-center gap-3 border-b border-rule-strong pb-2">
                        <input
                          ref={followRef}
                          type="text"
                          value={follow}
                          onChange={(e) => setFollow(e.target.value)}
                          onKeyDown={(e) => e.key === "Enter" && onFollow()}
                          placeholder="stretch to $5k · make it lower-key · just dinner and a nightcap"
                          className="serif-it text-[18px] flex-1 placeholder:text-rule-strong outline-none"
                          disabled={composing}
                        />
                        <button
                          onClick={onFollow}
                          disabled={composing || !follow.trim()}
                          className="eyebrow text-accent hover:text-ink transition-colors duration-300 disabled:opacity-40"
                        >
                          Try again →
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* items reveal */}
              {items.length > 0 && (
                <div className="border-t border-rule pt-8 space-y-4">
                  <div className="eyebrow">— The Day, As Composed —</div>
                  <ol className="space-y-4 pl-0">
                    {items.slice(0, revealCount).map((it, idx) => (
                      <motion.li
                        key={it.id}
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{
                          duration: 0.6,
                          ease: [0.32, 0.72, 0, 1],
                        }}
                        className="border-b border-rule pb-4"
                      >
                        <div className="flex items-baseline justify-between gap-4">
                          <div className="flex-1 min-w-0">
                            <div className="eyebrow num mb-1">
                              {String(idx + 1).padStart(2, "0")} · {it.category} · {it.location}
                            </div>
                            <h3 className="serif text-[22px] leading-tight">
                              {it.title}
                            </h3>
                            <p className="text-[13px] text-ink/70 mt-1 leading-snug">
                              {it.description}
                            </p>
                            {it.externalUrl ? (
                              <a
                                href={it.externalUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="serif-it text-[14px] text-accent border-b border-accent inline-block mt-2 hover:text-ink hover:border-ink transition-colors duration-300"
                              >
                                {merchantOf(it.externalUrl)
                                  ? `Open at ${merchantOf(it.externalUrl)} →`
                                  : "Open →"}
                              </a>
                            ) : (
                              <div className="eyebrow text-mute mt-2">
                                No direct link · search the merchant
                              </div>
                            )}
                          </div>
                          <div className="text-right num">
                            <div className="eyebrow leading-none mb-1">{it.currency}</div>
                            <div className="serif text-[28px] leading-none">
                              {formatMoney(it.price, it.currency)}
                            </div>
                          </div>
                        </div>
                      </motion.li>
                    ))}
                  </ol>

                  {revealCount >= items.length && (
                    <motion.div
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{ duration: 0.6, delay: 0.2 }}
                      className="pt-6 space-y-6"
                    >
                      <div className="leader text-[14px]">
                        <span className="eyebrow">Subtotal</span>
                        <span className="leader-fill" />
                        <span className="serif text-[22px] num">
                          {formatMoney(
                            latestSubtotal ||
                              items.reduce((s, i) => s + i.price, 0),
                            latestCurrency ||
                              items[0]?.currency ||
                              "AUD",
                          )}
                        </span>
                      </div>

                      {followCount < FOLLOWUP_LIMIT ? (
                        <div className="border-t border-rule pt-6">
                          <div className="eyebrow mb-3">
                            — A small adjustment? ({FOLLOWUP_LIMIT - followCount}{" "}
                            left) —
                          </div>
                          <div className="flex items-center gap-3 border-b border-rule-strong pb-2">
                            <input
                              ref={followRef}
                              type="text"
                              value={follow}
                              onChange={(e) => setFollow(e.target.value)}
                              onKeyDown={(e) => e.key === "Enter" && onFollow()}
                              placeholder="swap the dinner · make it more low-key · stretch to $5k"
                              className="serif-it text-[18px] flex-1 placeholder:text-rule-strong outline-none"
                              disabled={composing}
                            />
                            <button
                              onClick={onFollow}
                              disabled={composing || !follow.trim()}
                              className="eyebrow text-accent disabled:opacity-30"
                            >
                              send →
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="border-t border-rule pt-6 text-center serif-it text-[16px] text-mute">
                          The day is set. Compose the receipt when ready.
                        </div>
                      )}

                      <div className="flex justify-center pt-4">
                        <motion.button
                          onClick={composeReceipt}
                          disabled={finalizing}
                          whileHover={{ scale: 1.02 }}
                          className="serif-it text-[22px] pb-1 border-b border-ink hover:border-accent hover:text-accent transition-colors duration-400"
                        >
                          {finalizing ? "Composing receipt…" : "Compose receipt →"}
                        </motion.button>
                      </div>
                    </motion.div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function parseBudgetOverride(prompt: string): number | null {
  // Match $5k, 5k, $5,000, 800, "to 1200", "cap at 800", "stretch to $5k".
  // Use the LAST plausible numeric token in the prompt — budget intents
  // tend to land at the end of a phrase ("swap dinner for 2 people, cap
  // at $800"), and earlier numbers like party size shouldn't win.
  const re = /\$?\s*([0-9][0-9,\.]*)\s*([kK])?\b/g;
  let chosen: number | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(prompt)) !== null) {
    const raw = parseFloat(m[1].replace(/,/g, ""));
    if (!isFinite(raw) || raw <= 0) continue;
    const value = m[2] ? raw * 1000 : raw;
    // Reject implausibly small numbers (likely party size, hours, etc).
    if (value < 50) continue;
    chosen = Math.round(value);
  }
  return chosen;
}

function lastNarrative(turns: Turn[]): string | null {
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].role === "concierge") return turns[i].content;
  }
  return null;
}

const SUGGESTIONS = [
  "$4k and a free Saturday in Lisbon",
  "$2,500, just want to feel calm",
  "A long weekend with my mother in Tasmania",
  "$8k, somewhere I've never been",
];

function Typewriter({ text }: { text: string }) {
  const [shown, setShown] = useState("");
  useEffect(() => {
    setShown("");
    let i = 0;
    const id = setInterval(() => {
      i++;
      setShown(text.slice(0, i));
      if (i >= text.length) clearInterval(id);
    }, 18);
    return () => clearInterval(id);
  }, [text]);
  return (
    <p className="serif-it text-[20px] leading-snug text-ink/90">
      {shown}
      <AnimatePresence>
        {shown.length < text.length && (
          <motion.span
            initial={{ opacity: 0 }}
            animate={{ opacity: [0.2, 1, 0.2] }}
            transition={{ duration: 1.0, repeat: Infinity }}
            className="inline-block w-[8px] h-[1em] align-baseline ml-1 bg-accent"
          />
        )}
      </AnimatePresence>
    </p>
  );
}

type StreamHandlers = {
  onReply: (text: string) => void;
  onNarrative: (text: string) => void;
  onItem: (item: ConciergeItem) => void;
  onDone: (data: {
    items: ConciergeItem[];
    narrative: string;
    reply: string;
    subtotal: number;
    remainder: number;
    budget: number | null;
    currency: string;
  }) => void;
};

// Consume the SSE concierge stream. Returns true when the server emitted
// at least one usable signal (a reply, narrative, or item) — in which
// case the caller should NOT fall back to the non-streaming endpoint.
// Returns false on transport failure or empty/error stream so the caller
// can retry against `/api/concierge/compose`.
async function streamCompose(
  body: unknown,
  handlers: StreamHandlers,
): Promise<boolean> {
  let response: Response;
  try {
    response = await fetch("/api/concierge/compose/stream", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify(body),
    });
  } catch {
    return false;
  }
  if (!response.ok || !response.body) return false;

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sawAnything = false;
  let sawDone = false;
  let sawError = false;

  const handleEvent = (eventName: string, dataStr: string) => {
    let data: unknown;
    try {
      data = JSON.parse(dataStr);
    } catch {
      return;
    }
    if (eventName === "reply" && data && typeof (data as { text?: unknown }).text === "string") {
      sawAnything = true;
      handlers.onReply((data as { text: string }).text);
    } else if (eventName === "narrative" && data && typeof (data as { text?: unknown }).text === "string") {
      sawAnything = true;
      handlers.onNarrative((data as { text: string }).text);
    } else if (eventName === "item" && data && typeof (data as { item?: unknown }).item === "object") {
      sawAnything = true;
      handlers.onItem((data as { item: ConciergeItem }).item);
    } else if (eventName === "done" && data && typeof data === "object") {
      sawDone = true;
      sawAnything = true;
      handlers.onDone(data as Parameters<StreamHandlers["onDone"]>[0]);
    } else if (eventName === "error") {
      sawError = true;
    }
  };

  const drainBuffer = () => {
    let sep = buffer.indexOf("\n\n");
    while (sep !== -1) {
      const chunk = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      let eventName = "message";
      const dataLines: string[] = [];
      for (const rawLine of chunk.split("\n")) {
        if (!rawLine || rawLine.startsWith(":")) continue;
        if (rawLine.startsWith("event:")) {
          eventName = rawLine.slice(6).trim();
        } else if (rawLine.startsWith("data:")) {
          dataLines.push(rawLine.slice(5).replace(/^ /, ""));
        }
      }
      if (dataLines.length > 0) {
        handleEvent(eventName, dataLines.join("\n"));
      }
      sep = buffer.indexOf("\n\n");
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      drainBuffer();
    }
    buffer += decoder.decode();
    if (buffer.length > 0 && !buffer.endsWith("\n\n")) buffer += "\n\n";
    drainBuffer();
  } catch {
    return false;
  }

  if (sawError && !sawDone) return false;
  return sawAnything && sawDone;
}

function TypingDots() {
  return (
    <span className="inline-flex gap-0.5 ml-1">
      {[0, 1, 2].map((i) => (
        <motion.span
          key={i}
          animate={{ opacity: [0.2, 1, 0.2] }}
          transition={{ duration: 1.2, repeat: Infinity, delay: i * 0.2 }}
        >
          .
        </motion.span>
      ))}
    </span>
  );
}
