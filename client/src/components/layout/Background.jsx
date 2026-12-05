import { memo } from "react";

/**
 * Full-screen backdrop. When the store has uploaded a dashboard background (Settings > Appearance)
 * that photo is used; otherwise an illustrated dim luxury interior (walnut panelling, arched window,
 * warm pendant light, lounge chair). Both sit under a dark overlay and blur, like the reference.
 */
function Background({ image }) {
  return (
    <div aria-hidden="true" className="no-print pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-charcoal">
      {image ? (
        <img src={image} alt="" className="absolute inset-0 size-full scale-105 object-cover blur-[3px]" />
      ) : (
        <svg className="absolute inset-0 size-full scale-105 blur-[2px]" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">
          <defs>
            <linearGradient id="wall" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#1d1916" />
              <stop offset="1" stopColor="#120f0d" />
            </linearGradient>
            <linearGradient id="floor" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#2a211b" />
              <stop offset="1" stopColor="#0d0b0a" />
            </linearGradient>
            <linearGradient id="slat" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#3a2a1d" />
              <stop offset="0.5" stopColor="#4a3524" />
              <stop offset="1" stopColor="#2c2016" />
            </linearGradient>
            <linearGradient id="window" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#5d6f86" />
              <stop offset="0.6" stopColor="#2f3a49" />
              <stop offset="1" stopColor="#1a1f27" />
            </linearGradient>
            <radialGradient id="lamp" cx="0.5" cy="0.5" r="0.5">
              <stop offset="0" stopColor="#ffb468" stopOpacity="0.95" />
              <stop offset="0.25" stopColor="#ff8a2a" stopOpacity="0.45" />
              <stop offset="1" stopColor="#ff8a2a" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="pool" cx="0.5" cy="0.5" r="0.5">
              <stop offset="0" stopColor="#ffb06a" stopOpacity="0.35" />
              <stop offset="1" stopColor="#ffb06a" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="cool" cx="0.5" cy="0.5" r="0.5">
              <stop offset="0" stopColor="#8fb3d9" stopOpacity="0.25" />
              <stop offset="1" stopColor="#8fb3d9" stopOpacity="0" />
            </radialGradient>
          </defs>
          <rect width="1600" height="1000" fill="url(#wall)" />
          {/* walnut slat panelling */}
          {Array.from({ length: 22 }, (_, i) => (
            <rect key={i} x={80 + i * 26} y="90" width="18" height="640" rx="3" fill="url(#slat)" opacity={0.55 + (i % 3) * 0.12} />
          ))}
          {/* arched window */}
          <path d="M980 740 V330 a190 190 0 0 1 380 0 V740 Z" fill="url(#window)" />
          <path d="M1170 140 V740 M980 470 H1360" stroke="#141110" strokeWidth="10" />
          <ellipse cx="1170" cy="420" rx="360" ry="320" fill="url(#cool)" />
          {/* floor */}
          <rect y="730" width="1600" height="270" fill="url(#floor)" />
          <rect y="728" width="1600" height="4" fill="#3b2d22" opacity="0.8" />
          {/* lounge chair + side table */}
          <path d="M640 760 q-10 -150 40 -175 h190 q50 25 40 175 Z" fill="#2b221c" />
          <rect x="620" y="690" width="290" height="90" rx="26" fill="#3a2c22" />
          <rect x="640" y="775" width="10" height="70" fill="#1a1411" />
          <rect x="880" y="775" width="10" height="70" fill="#1a1411" />
          <circle cx="1440" cy="760" r="56" fill="#231b16" />
          <rect x="1434" y="760" width="12" height="90" fill="#1a1411" />
          {/* pendant lamp */}
          <rect x="463" y="0" width="3" height="300" fill="#2a221d" />
          <path d="M410 300 h110 l-20 -50 h-70 Z" fill="#c9a06a" opacity="0.9" />
          <circle cx="465" cy="320" r="340" fill="url(#lamp)" />
          <ellipse cx="560" cy="800" rx="420" ry="90" fill="url(#pool)" />
        </svg>
      )}
      {/* dark overlay + warm vignette */}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_left,rgba(255,138,42,0.12),transparent_55%),radial-gradient(ellipse_at_bottom_right,rgba(232,192,122,0.07),transparent_50%)]" />
      <div className={image ? "absolute inset-0 bg-black/55" : "absolute inset-0 bg-black/30"} />
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_30%,rgba(0,0,0,0.65)_100%)]" />
    </div>
  );
}

export default memo(Background);
