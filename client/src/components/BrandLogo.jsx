import { useId } from "react";
import { cx } from "./ui/primitives.jsx";
import { AD_STYLES_PATH } from "../lib/adStylesPath.js";

/**
 * Glassy AD Styles brand mark.
 * - `mark`: clipped AD monogram for compact/collapsed tiles.
 * - `full`: complete AD Styles wordmark inside a subtle frosted-glass badge.
 */
export function BrandLogo({ variant = "full", className, imgClassName }) {
  const uid = useId().replace(/:/g, "");
  const gradId = `ad-logo-grad-${uid}`;
  const isMark = variant === "mark";
  return (
    <span
      className={cx(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-white/[0.14] bg-gradient-to-br from-white/[0.11] via-white/[0.04] to-white/[0.02] backdrop-blur-md shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_6px_18px_rgba(171,45,41,0.24)]",
        isMark ? "size-10 p-1.5" : "px-3.5 py-2",
        className,
      )}
      role="img"
      aria-label="AD Styles"
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-1/2 bg-gradient-to-b from-white/[0.16] to-transparent"
      />
      <svg
        viewBox={isMark ? "0 -4 264 162" : "0 -4 654 192"}
        className={cx(
          "relative block drop-shadow-[0_2px_8px_rgba(200,48,44,0.35)]",
          isMark ? "h-full w-full" : "h-8 w-auto",
          imgClassName,
        )}
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <linearGradient id={gradId} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="186">
            <stop offset="0" stopColor="#e33b35" />
            <stop offset="0.52" stopColor="#bf2a26" />
            <stop offset="1" stopColor="#941d1c" />
          </linearGradient>
        </defs>
        <path fill={`url(#${gradId})`} fillRule="evenodd" d={AD_STYLES_PATH} />
      </svg>
    </span>
  );
}
