import { useSoundPref } from "../lib/sound";

export default function SoundToggle({ className = "" }: { className?: string }) {
  const { pref, toggle } = useSoundPref();
  return (
    <button
      onClick={toggle}
      aria-label={pref === "on" ? "Mute sound" : "Unmute sound"}
      aria-pressed={pref === "on"}
      className={`eyebrow hover:text-ink transition-colors duration-200 ${className}`}
    >
      ♪ Sound {pref === "on" ? "on" : "off"}
    </button>
  );
}
