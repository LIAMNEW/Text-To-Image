import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { motion, AnimatePresence } from "framer-motion";
import { useComposeSpend } from "@workspace/api-client-react";
import { useStore } from "../store";
import { playSound } from "../lib/sound";

export default function Spend() {
  const [, setLocation] = useLocation();
  const budget = useStore((s) => s.budget);
  const itemIds = useStore((s) => s.rightSwiped);
  const setReceipt = useStore((s) => s.setReceipt);
  const compose = useComposeSpend();
  const fired = useRef(false);
  const [errored, setErrored] = useState(false);

  const tryCompose = () => {
    setErrored(false);
    compose.mutate(
      { data: { budget, itemIds } },
      {
        onSuccess: (data) => {
          setReceipt(data);
          setLocation("/receipt");
        },
        onError: () => setErrored(true),
      },
    );
  };

  useEffect(() => {
    if (fired.current) return;
    fired.current = true;
    if (itemIds.length === 0) {
      setLocation("/stack");
      return;
    }
    // The "Spend It →" tap that brought us here was the user gesture
    // that unlocks audio for the first time in this session.
    playSound("commit");
    tryCompose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="relative min-h-screen w-full bg-ink text-paper overflow-hidden flex items-center justify-center">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 1.2, ease: [0.32, 0.72, 0, 1] }}
        className="text-center px-8"
      >
        <div className="eyebrow text-paper/50 mb-6">— Composing —</div>
        <h1 className="serif text-[44px] sm:text-[64px] leading-[1.05] text-paper">
          {errored ? "A moment of static." : "Composing your day."}
        </h1>
        <motion.div
          initial={{ scaleX: 0 }}
          animate={{ scaleX: 1 }}
          transition={{ duration: 1.6, ease: [0.32, 0.72, 0, 1] }}
          style={{ transformOrigin: "left" }}
          className="mx-auto mt-10 h-px w-32 bg-accent"
        />
        <AnimatePresence>
          {errored && (
            <motion.div
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              className="mt-10 flex items-center justify-center gap-6"
            >
              <button
                onClick={tryCompose}
                className="serif-it text-[18px] text-paper border-b border-paper/60 hover:text-accent hover:border-accent transition-colors duration-300"
              >
                Try again →
              </button>
              <button
                onClick={() => setLocation("/stack")}
                className="eyebrow text-paper/60 hover:text-paper"
              >
                ← Back to the stack
              </button>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </div>
  );
}
