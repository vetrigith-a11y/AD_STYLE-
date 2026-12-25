import { motion } from "framer-motion";
import { AlertTriangle, Check, ChevronLeft, ChevronRight, ImageOff, Loader2, RefreshCw, Search, Trash2, X } from "lucide-react";
import { forwardRef, useEffect, useId, useRef, useState } from "react";
import { titleCase } from "../../lib/format.js";
import { playDelete, playToggle } from "../../lib/uiSound.js";

export const cx = (...classes) => classes.filter(Boolean).join(" ");

/* ---------------- Surfaces ---------------- */

export function GlassCard({ as: Tag = "section", className, children, hover = false, delay = 0, ...props }) {
  const MotionTag = motion[Tag] || motion.section;
  return (
    <MotionTag
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.45, delay, ease: [0.22, 1, 0.36, 1] }}
      whileHover={hover ? { y: -4, transition: { duration: 0.25 } } : undefined}
      className={cx("glass sheen rounded-3xl", className)}
      {...props}
    >
      {children}
    </MotionTag>
  );
}

export function CardHeader({ title, subtitle, icon: Icon, actions, className }) {
  return (
    <div className={cx("flex flex-wrap items-start justify-between gap-3", className)}>
      <div className="flex min-w-0 items-center gap-3">
        {Icon && (
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-white/[0.06] text-accent-2 ring-1 ring-white/10">
            <Icon className="size-[18px]" />
          </span>
        )}
        <div className="min-w-0">
          <h2 className="truncate text-[15px] font-semibold text-ink">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-ink-3">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }) {
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }} className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="font-display text-3xl font-semibold tracking-tight text-ink sm:text-[2.1rem]">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-ink-2">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </motion.div>
  );
}

/* ---------------- Buttons ---------------- */

const BUTTON_VARIANTS = {
  primary: "bg-gradient-to-r from-[#ff8a2a] to-[#ff6514] text-white shadow-glow hover:brightness-110 active:brightness-95",
  secondary: "bg-white/[0.07] text-ink ring-1 ring-white/10 hover:bg-white/[0.12]",
  ghost: "text-ink-2 hover:bg-white/[0.07] hover:text-ink",
  danger: "bg-bad/15 text-[#ff8b8b] ring-1 ring-bad/30 hover:bg-bad/25",
};
const BUTTON_SIZES = { sm: "h-8 px-3 text-xs gap-1.5 rounded-lg", md: "h-10 px-4 text-sm gap-2 rounded-xl", lg: "h-11 px-5 text-sm gap-2 rounded-xl" };

export const Button = forwardRef(function Button({ variant = "secondary", size = "md", icon: Icon, loading, className, children, disabled, type = "button", ...props }, ref) {
  return (
    <motion.button
      ref={ref}
      type={type}
      whileTap={{ scale: 0.97 }}
      disabled={disabled || loading}
      className={cx(
        "inline-flex shrink-0 items-center justify-center font-medium whitespace-nowrap transition-[background,filter,color,box-shadow] duration-200 disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
        BUTTON_VARIANTS[variant],
        BUTTON_SIZES[size],
        className,
      )}
      {...props}
    >
      {loading ? <Loader2 className="size-4 animate-spin" /> : Icon && <Icon className={size === "sm" ? "size-3.5" : "size-4"} />}
      {children}
    </motion.button>
  );
});

/**
 * Button-to-progress pill: fills horizontally left-to-right in red-orange up to 100%
 * while an upload or publish action is active, keeping existing button geometry unchanged.
 */
export const ProgressButton = forwardRef(function ProgressButton({
  variant = "secondary",
  size = "md",
  icon: Icon,
  progress = null,
  done = false,
  busyLabel,
  doneLabel,
  className,
  children,
  disabled,
  type = "button",
  ...props
}, ref) {
  const active = progress !== null && progress !== undefined;
  const pct = active ? Math.max(0, Math.min(100, Math.round(Number(progress) || 0))) : 0;
  return (
    <motion.button
      ref={ref}
      type={type}
      whileTap={!active && !done ? { scale: 0.97 } : undefined}
      disabled={disabled || active}
      aria-busy={active || undefined}
      className={cx(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden font-medium whitespace-nowrap transition-[background,filter,color,box-shadow,border-color] duration-200 disabled:pointer-events-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
        active ? "bg-white/[0.08] text-white ring-1 ring-white/15" : done ? "btn-progress-fill text-white ring-1 ring-[#f87171]/40" : BUTTON_VARIANTS[variant],
        BUTTON_SIZES[size],
        disabled && !active && !done && "opacity-50",
        className,
      )}
      {...props}
    >
      {(active || done) && (
        <span
          aria-hidden="true"
          className="btn-progress-fill pointer-events-none absolute inset-y-0 left-0 transition-[width] duration-150 ease-out"
          style={{ width: `${done ? 100 : pct}%` }}
        />
      )}
      <span className="relative z-10 inline-flex items-center gap-1.5 tabular-nums">
        {done ? (
          <Check className={size === "sm" ? "size-3.5" : "size-4"} />
        ) : active ? (
          <Loader2 className={cx("animate-spin", size === "sm" ? "size-3.5" : "size-4")} />
        ) : Icon ? (
          <Icon className={size === "sm" ? "size-3.5" : "size-4"} />
        ) : null}
        <span>
          {done ? (doneLabel || "Done") : active ? `${busyLabel ? `${busyLabel} ` : ""}${pct}%` : children}
        </span>
      </span>
    </motion.button>
  );
});

/**
 * Press-and-hold destructive pill button: holding fills red left-to-right to 100%
 * and triggers `onConfirm`. Releasing early smoothly cancels with zero accidental deletes.
 */
export function HoldToDeleteButton({
  label = "Hold to delete",
  busyLabel = "Deleting…",
  durationMs = 1150,
  size = "sm",
  disabled = false,
  busy = false,
  onConfirm,
  className,
  icon: Icon = Trash2,
  title,
}) {
  const [holding, setHolding] = useState(false);
  const [pct, setPct] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const rafRef = useRef(0);
  const startRef = useRef(0);
  const firedRef = useRef(false);

  const stop = (reset = true) => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = 0;
    setHolding(false);
    if (reset) setPct(0);
  };

  useEffect(() => () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
  }, []);

  const begin = (event) => {
    event.stopPropagation();
    if (disabled || busy || confirmed || rafRef.current) return;
    if (event.type === "pointerdown" && event.button !== 0 && event.pointerType === "mouse") return;
    firedRef.current = false;
    setHolding(true);
    startRef.current = performance.now();
    const tick = (now) => {
      const next = Math.min(100, ((now - startRef.current) / durationMs) * 100);
      setPct(next);
      if (next >= 100 && !firedRef.current) {
        firedRef.current = true;
        stop(false);
        setConfirmed(true);
        playDelete();
        Promise.resolve(onConfirm?.()).finally(() => {
          setTimeout(() => {
            setConfirmed(false);
            setPct(0);
          }, 320);
        });
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const cancel = (event) => {
    event?.stopPropagation();
    if (!firedRef.current) stop(true);
  };

  const onKeyDown = (event) => {
    if ((event.key === " " || event.key === "Enter") && !event.repeat) {
      event.preventDefault();
      begin(event);
    }
  };

  const onKeyUp = (event) => {
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      cancel(event);
    }
  };

  const activeFill = busy || confirmed ? 100 : pct;

  return (
    <button
      type="button"
      disabled={disabled || busy}
      title={title || label}
      aria-label={label}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={begin}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onContextMenu={(event) => event.preventDefault()}
      className={cx(
        "relative inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full font-medium whitespace-nowrap touch-none transition-[transform,box-shadow,color,border-color,opacity] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bad disabled:pointer-events-none disabled:opacity-45",
        size === "sm" ? "h-8 px-3 text-xs gap-1.5" : "h-10 px-4 text-sm gap-2",
        holding ? "scale-[0.97] text-white ring-1 ring-[#ef4444]/70" : "bg-white/[0.06] text-ink-2 ring-1 ring-white/15 hover:text-white hover:ring-[#ef4444]/45",
        (busy || confirmed) && "text-white ring-1 ring-[#ef4444]/60",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cx(
          "btn-progress-fill pointer-events-none absolute inset-y-0 left-0",
          !holding && !busy && !confirmed && "transition-[width] duration-200 ease-out",
        )}
        style={{ width: `${activeFill}%` }}
      />
      <span className="relative z-10 inline-flex items-center gap-1.5">
        {busy ? (
          <Loader2 className={cx("animate-spin", size === "sm" ? "size-3.5" : "size-4")} />
        ) : confirmed ? (
          <Check className={size === "sm" ? "size-3.5" : "size-4"} />
        ) : (
          <Icon className={size === "sm" ? "size-3.5" : "size-4"} />
        )}
        <span>{busy ? busyLabel : label}</span>
      </span>
    </button>
  );
}

export function IconButton({ icon: Icon, label, className, badge, ...props }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx("relative grid size-10 shrink-0 place-items-center rounded-xl text-ink-2 transition hover:bg-white/[0.08] hover:text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40", className)}
      {...props}
    >
      <Icon className="size-[18px]" />
      {badge > 0 && (
        <span className="absolute -right-0.5 -top-0.5 grid min-w-[18px] place-items-center rounded-full bg-accent px-1 text-[10px] font-bold leading-[18px] text-white shadow-glow">
          {badge > 99 ? "99+" : badge}
        </span>
      )}
    </button>
  );
}

/* ---------------- Form fields ---------------- */

export function Field({ label, error, hint, children, className, required }) {
  return (
    <label className={cx("block", className)}>
      {label && (
        <span className="mb-1.5 block text-xs font-medium text-ink-2">
          {label}
          {required && <span className="text-accent"> *</span>}
        </span>
      )}
      {children}
      {error ? <span className="mt-1 block text-xs text-[#ff8b8b]">{error}</span> : hint ? <span className="mt-1 block text-xs text-ink-3">{hint}</span> : null}
    </label>
  );
}

export const Input = forwardRef(function Input({ className, error, ...props }, ref) {
  return <input ref={ref} className={cx("field", className)} aria-invalid={error ? "true" : undefined} {...props} />;
});

export const Textarea = forwardRef(function Textarea({ className, error, ...props }, ref) {
  return <textarea ref={ref} className={cx("field min-h-24 resize-y", className)} aria-invalid={error ? "true" : undefined} {...props} />;
});

export function Select({ className, children, error, ...props }) {
  return (
    <select className={cx("field cursor-pointer", className)} aria-invalid={error ? "true" : undefined} {...props}>
      {children}
    </select>
  );
}

export function Toggle({ checked, onChange, label, description, disabled }) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4">
      {(label || description) && (
        <label htmlFor={id} className="min-w-0 cursor-pointer">
          <span className="block text-sm text-ink">{label}</span>
          {description && <span className="block text-xs text-ink-3">{description}</span>}
        </label>
      )}
      <button
        id={id}
        type="button"
        role="switch"
        data-ui-sound="custom"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => {
          playToggle(!checked);
          onChange(!checked);
        }}
        className={cx("relative h-6 w-11 shrink-0 rounded-full transition-colors duration-300 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50", checked ? "bg-gradient-to-r from-[#ff8a2a] to-[#ff6514]" : "bg-white/15")}
      >
        <motion.span layout transition={{ type: "spring", stiffness: 500, damping: 32 }} className={cx("absolute top-0.5 size-5 rounded-full bg-white shadow", checked ? "right-0.5" : "left-0.5")} />
      </button>
    </div>
  );
}

export function SearchInput({ value, onChange, placeholder = "Search…", className }) {
  return (
    <div className={cx("relative", className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
      <input type="search" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} className="field pl-9 pr-8" />
      {value && (
        <button type="button" onClick={() => onChange("")} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-ink-3 hover:text-ink">
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}

/** A row of mutually exclusive choices with a sliding highlight. */
export function Segmented({ options, value, onChange, size = "md", layoutId }) {
  const fallbackId = useId();
  return (
    <div className="inline-flex max-w-full overflow-x-auto rounded-xl bg-black/25 p-1 ring-1 ring-white/10" role="tablist">
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(option.value)}
            className={cx("relative whitespace-nowrap rounded-lg font-medium transition-colors", size === "sm" ? "px-2.5 py-1 text-xs" : "px-3.5 py-1.5 text-sm", active ? "text-white" : "text-ink-3 hover:text-ink")}
          >
            {active && <motion.span layoutId={layoutId || fallbackId} className="absolute inset-0 rounded-lg bg-gradient-to-r from-[#ff8a2a]/90 to-[#ff6514]/90 shadow-glow" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
            <span className="relative">
              {option.label}
              {option.count !== undefined && <span className={cx("ml-1.5 text-[11px]", active ? "text-white/80" : "text-ink-3")}>{option.count}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/* ---------------- Status ---------------- */

const TONES = {
  neutral: "bg-white/[0.07] text-ink-2 ring-white/10",
  accent: "bg-accent/15 text-accent-2 ring-accent/30",
  ok: "bg-ok/12 text-[#6fe0ad] ring-ok/25",
  warn: "bg-warn/12 text-[#ffd27a] ring-warn/25",
  bad: "bg-bad/12 text-[#ff9292] ring-bad/25",
  info: "bg-info/12 text-[#9cc4ff] ring-info/25",
  violet: "bg-[#9085e9]/15 text-[#c0b8ff] ring-[#9085e9]/30",
};

export function Badge({ tone = "neutral", children, dot, className }) {
  return (
    <span className={cx("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1", TONES[tone], className)}>
      {dot && <span className="size-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}

const STATUS_TONES = {
  pending: "warn", confirmed: "info", processing: "violet", shipped: "accent", delivered: "ok", cancelled: "bad",
  manual_review: "bad",
  paid: "ok", authorized: "info", refund_pending: "warn", failed: "bad", refunded: "neutral",
  paid_sql_sync_pending: "warn", sql_sync_in_progress: "info", synced_to_sql: "ok",
  sql_sync_failed_retry: "warn", paid_stock_conflict_manual_review: "bad",
  published: "ok", draft: "neutral",
  live: "ok", scheduled: "info", expired: "neutral", exhausted: "warn", inactive: "neutral",
  approved: "ok", hidden: "neutral",
  active: "ok", blocked: "bad",
  in: "ok", low: "warn", out: "bad",
};
const STATUS_LABELS = {
  in: "In stock",
  low: "Low stock",
  out: "Out of stock",
  pending: "Pending",
  manual_review: "Manual review",
  authorized: "Authorized",
  refund_pending: "Refund pending",
  paid_sql_sync_pending: "SQL sync pending",
  sql_sync_in_progress: "Syncing to SQL",
  synced_to_sql: "Synced to SQL",
  sql_sync_failed_retry: "Sync retry pending",
  paid_stock_conflict_manual_review: "Stock conflict",
};

export function StatusBadge({ status, label }) {
  return <Badge tone={STATUS_TONES[status] || "neutral"} dot>{label || STATUS_LABELS[status] || titleCase(status)}</Badge>;
}

/* ---------------- Feedback states ---------------- */

export function Skeleton({ className }) {
  return <div className={cx("skeleton", className)} />;
}

export function EmptyState({ icon: Icon, title, description, action, compact }) {
  return (
    <div className={cx("flex flex-col items-center justify-center text-center", compact ? "px-4 py-8" : "px-6 py-14")}>
      {Icon && (
        <span className="mb-4 grid size-14 place-items-center rounded-2xl bg-gradient-to-br from-white/10 to-white/[0.02] text-accent-2 ring-1 ring-white/10">
          <Icon className="size-6" />
        </span>
      )}
      <p className="text-sm font-semibold text-ink">{title}</p>
      {description && <p className="mt-1 max-w-sm text-xs leading-relaxed text-ink-3">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry }) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
      <AlertTriangle className="size-7 text-bad" />
      <p className="max-w-md text-sm text-ink-2">{error?.message || "Something went wrong."}</p>
      {onRetry && <Button size="sm" icon={RefreshCw} onClick={onRetry}>Try again</Button>}
    </div>
  );
}

/* ---------------- Media ---------------- */

/** Product/category image with a graceful fallback when the file is missing. */
export function Thumb({ src, alt = "", className }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return (
      <span className={cx("grid shrink-0 place-items-center bg-white/[0.05] text-ink-3 ring-1 ring-white/10", className)}>
        <ImageOff className="size-4" />
      </span>
    );
  }
  return <img src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} className={cx("shrink-0 object-cover ring-1 ring-white/10", className)} />;
}

/* ---------------- Tables ---------------- */

export function Table({ children, minWidth = 760 }) {
  return (
    <div className="-mx-1 overflow-x-auto px-1">
      <table className="w-full border-separate border-spacing-0 text-left text-sm" style={{ minWidth }}>
        {children}
      </table>
    </div>
  );
}

export function Th({ children, className, align = "left" }) {
  return <th className={cx("border-b border-white/[0.08] px-3 pb-3 text-[11px] font-semibold tracking-wider whitespace-nowrap text-ink-3 uppercase", align === "right" && "text-right", className)}>{children}</th>;
}

export function Td({ children, className, align = "left", ...props }) {
  return <td className={cx("border-b border-white/[0.05] px-3 py-3 align-middle text-ink-2", align === "right" && "text-right", className)} {...props}>{children}</td>;
}

export function Tr({ children, onClick, className }) {
  return (
    <tr onClick={onClick} className={cx("transition-colors hover:bg-white/[0.035]", onClick && "cursor-pointer", className)}>
      {children}
    </tr>
  );
}

export function TableSkeleton({ rows = 6, cols = 5 }) {
  return (
    <div className="space-y-3 py-2">
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="flex items-center gap-4">
          <Skeleton className="size-10 rounded-xl" />
          {Array.from({ length: cols - 1 }, (_, col) => <Skeleton key={col} className="h-3.5 flex-1" />)}
        </div>
      ))}
    </div>
  );
}

export function Pagination({ page, pages, total, limit, onChange }) {
  if (!total) return null;
  const from = (page - 1) * limit + 1;
  const to = Math.min(total, page * limit);
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-ink-3">
      <span>
        Showing <b className="font-semibold text-ink-2">{from}–{to}</b> of <b className="font-semibold text-ink-2">{total}</b>
      </span>
      <div className="flex items-center gap-1">
        <IconButton icon={ChevronLeft} label="Previous page" disabled={page <= 1} onClick={() => onChange(page - 1)} className="size-8" />
        <span className="px-2 text-ink-2">
          Page {page} of {pages}
        </span>
        <IconButton icon={ChevronRight} label="Next page" disabled={page >= pages} onClick={() => onChange(page + 1)} className="size-8" />
      </div>
    </div>
  );
}

/** Change indicator for stat cards. */
export function Trend({ value, suffix = "vs previous 30 days" }) {
  if (value === null || value === undefined) return <span className="text-[11px] text-ink-3">No earlier period to compare</span>;
  const up = value >= 0;
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] text-ink-3">
      <span className={cx("inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 font-semibold", up ? "bg-ok/12 text-[#6fe0ad]" : "bg-bad/12 text-[#ff9292]")}>
        {up ? "▲" : "▼"} {Math.abs(value).toFixed(1)}%
      </span>
      {suffix}
    </span>
  );
}
