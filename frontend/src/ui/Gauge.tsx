import { useEffect, useId, useState } from "react";

/**
 * Semicircular, dynamic SVG gauge for a 0–100 value: a probability in EM («%») or a
 * trend index elsewhere («/100», never a percentage).
 * Calm blue gradient that warms to light peach at the top end (no traffic-light red/green);
 * the number and the words carry the meaning.
 */
export default function Gauge({ value, label, caption, unit = "%" }: { value: number; label: string; caption: string; unit?: "%" | "/100" }) {
  const id = useId().replace(/:/g, "");
  const clamped = Math.max(0, Math.min(100, value));
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setShown(clamped));
    return () => cancelAnimationFrame(frame);
  }, [clamped]);
  // Arc from (24,120) over the top to (216,120); pathLength=100 maps the dash to a percentage.
  const arc = "M 24 120 A 96 96 0 0 1 216 120";
  return (
    <div className="gauge" data-testid="prediction-gauge">
      <svg viewBox="0 0 240 132" role="img" aria-label={label}>
        <defs>
          <linearGradient id={`g-${id}`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#83B9E6" />
            <stop offset="45%" stopColor="#427CB5" />
            <stop offset="68%" stopColor="#A9A8E6" />
            <stop offset="86%" stopColor="#F7B98A" />
            <stop offset="100%" stopColor="#FFA463" />
          </linearGradient>
        </defs>
        <path d={arc} className="gauge-track" fill="none" strokeWidth="20" strokeLinecap="round" />
        <path d={arc} className="gauge-value" fill="none" stroke={`url(#g-${id})`} strokeWidth="20" strokeLinecap="round"
          pathLength={100} strokeDasharray="100 100" strokeDashoffset={100 - Math.max(shown, 0.5)} />
      </svg>
      <div className="gauge-center" aria-hidden="true">
        <span className="gauge-number" data-testid="prediction-gauge-value">{clamped}<small>{unit}</small></span>
        <span className="gauge-caption">{caption}</span>
      </div>
      <div className="gauge-scale" aria-hidden="true"><span>0</span><span>100</span></div>
    </div>
  );
}
