import { useState, useEffect } from "react";
import { useLocation } from "wouter";
import { motion, AnimatePresence, useMotionValue, useTransform, animate } from "framer-motion";
import { useGetCalibrationImages } from "@workspace/api-client-react";
import { useStore, type Vibe, ZERO_VIBE } from "../store";

const PAD = 120;

export default function Calibration() {
  const [, setLocation] = useLocation();
  const { data, isLoading, isError, refetch } = useGetCalibrationImages();
  const addVibe = useStore((s) => s.addVibe);
  const resetVibe = useStore((s) => s.resetVibe);
  const [index, setIndex] = useState(0);

  useEffect(() => {
    resetVibe();
  }, [resetVibe]);

  const x = useMotionValue(0);
  const rotate = useTransform(x, [-300, 0, 300], [-12, 0, 12]);
  const yes = useTransform(x, [0, 200], [0, 1]);
  const no = useTransform(x, [-200, 0], [1, 0]);

  const images = data ?? [];
  const current = images[index];
  const total = Math.min(images.length, 5);

  const advance = (vibeOrZero: Vibe) => {
    addVibe(vibeOrZero);
    if (index + 1 >= total) {
      setLocation("/stack");
    } else {
      setIndex(index + 1);
    }
  };

  const onDragEnd = (_e: unknown, info: { offset: { x: number } }) => {
    if (info.offset.x > PAD) {
      animate(x, 800, { duration: 0.4, ease: [0.32, 0.72, 0, 1] }).then(() => {
        x.set(0);
        if (current) advance(current.vibe);
      });
    } else if (info.offset.x < -PAD) {
      animate(x, -800, { duration: 0.4, ease: [0.32, 0.72, 0, 1] }).then(() => {
        x.set(0);
        if (current) advance({ ...ZERO_VIBE });
      });
    } else {
      animate(x, 0, { duration: 0.4, ease: [0.32, 0.72, 0, 1] });
    }
  };

  return (
    <div className="relative min-h-screen w-full overflow-hidden paper-noise">
      <div className="absolute top-0 left-0 right-0 px-6 pt-6 flex items-center justify-between z-20">
        <div className="eyebrow">SPLURGE / CALIBRATION</div>
        <div className="eyebrow num">
          {String(Math.min(index + 1, total)).padStart(2, "0")} / {String(total).padStart(2, "0")}
        </div>
      </div>

      <div className="absolute inset-0 flex items-center justify-center px-6 pt-16 pb-24">
        {isError ? (
          <div className="text-center">
            <div className="serif-it text-[24px] text-mute mb-6">The room is dim.</div>
            <button
              onClick={() => refetch()}
              className="serif-it text-[16px] border-b border-ink hover:border-accent hover:text-accent"
            >
              Try again →
            </button>
          </div>
        ) : isLoading ? (
          <div className="serif text-[24px] text-mute">Loading the room…</div>
        ) : images.length === 0 ? (
          <div className="text-center">
            <div className="serif-it text-[24px] text-mute mb-3">
              The room is empty tonight.
            </div>
            <div className="text-[13px] text-mute mb-6">
              Calibration images didn't load. You can try again or skip
              straight to the stack.
            </div>
            <div className="flex items-center justify-center gap-6">
              <button
                onClick={() => refetch()}
                className="serif-it text-[16px] border-b border-ink hover:border-accent hover:text-accent"
              >
                Try again →
              </button>
              <button
                onClick={() => setLocation("/stack")}
                className="eyebrow text-mute hover:text-ink"
              >
                Skip calibration →
              </button>
            </div>
          </div>
        ) : !current ? (
          <div className="serif text-[24px] text-mute">Loading the room…</div>
        ) : (
          <AnimatePresence mode="wait">
            <motion.div
              key={current.id}
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.5, ease: [0.32, 0.72, 0, 1] }}
              className="relative w-full max-w-[520px] aspect-[3/4]"
            >
              <motion.div
                drag="x"
                dragConstraints={{ left: 0, right: 0 }}
                dragElastic={0.6}
                style={{ x, rotate }}
                onDragEnd={onDragEnd}
                whileTap={{ cursor: "grabbing" }}
                className="absolute inset-0 cursor-grab"
              >
                <img
                  src={current.imageUrl}
                  alt={current.caption}
                  draggable={false}
                  className="w-full h-full object-cover select-none"
                  style={{
                    boxShadow:
                      "0 1px 2px rgba(26,24,20,0.06), 0 24px 60px rgba(26,24,20,0.18)",
                  }}
                />
                <motion.div
                  style={{ opacity: yes }}
                  className="absolute inset-0 pointer-events-none"
                >
                  <div className="absolute inset-0 ring-[6px] ring-accent ring-inset" />
                  <div className="absolute top-6 left-6 serif-it text-accent text-[40px] -rotate-6">
                    yes
                  </div>
                </motion.div>
                <motion.div
                  style={{ opacity: no }}
                  className="absolute inset-0 pointer-events-none"
                >
                  <div className="absolute inset-0 bg-paper/60 mix-blend-saturation" />
                  <div className="absolute top-6 right-6 serif-it text-ink/60 text-[40px] rotate-6">
                    no
                  </div>
                </motion.div>
              </motion.div>

              <div className="absolute -bottom-12 left-0 right-0 text-center">
                <div className="serif-it text-[18px] text-ink/80">
                  {current.caption}
                </div>
              </div>
            </motion.div>
          </AnimatePresence>
        )}
      </div>

      <div className="absolute bottom-6 left-0 right-0 px-6 flex items-center justify-center gap-8">
        <button
          onClick={() => current && advance({ ...ZERO_VIBE })}
          className="eyebrow hover:text-ink"
          disabled={!current}
        >
          ← No
        </button>
        <span className="text-mute">·</span>
        <button
          onClick={() => current && advance(current.vibe)}
          className="eyebrow text-accent"
          disabled={!current}
        >
          Yes →
        </button>
      </div>
    </div>
  );
}
