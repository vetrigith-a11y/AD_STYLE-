import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDismiss } from "../../lib/hooks.js";
import { Button, cx, IconButton } from "./primitives.jsx";

function useLockScroll(open) {
  useEffect(() => {
    if (!open) return undefined;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);
}

export function Modal({ open, onClose, title, subtitle, children, footer, size = "md" }) {
  useLockScroll(open);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => event.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  const widths = { sm: "max-w-md", md: "max-w-xl", lg: "max-w-3xl", xl: "max-w-5xl" };

  return createPortal(
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[80] flex items-end justify-center sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined}>
          <motion.div className="absolute inset-0 bg-black/60 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
          <motion.div
            initial={{ opacity: 0, y: 40, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 24, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 380, damping: 32 }}
            className={cx("glass-strong sheen relative flex max-h-[92dvh] w-full flex-col rounded-t-3xl sm:rounded-3xl", widths[size])}
          >
            <div className="flex items-start justify-between gap-4 border-b border-white/[0.07] px-5 py-4 sm:px-6">
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-ink">{title}</h2>
                {subtitle && <p className="mt-0.5 text-xs text-ink-3">{subtitle}</p>}
              </div>
              <IconButton icon={X} label="Close" onClick={onClose} className="-mr-2 -mt-1 size-9" />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">{children}</div>
            {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-white/[0.07] px-5 py-4 sm:px-6">{footer}</div>}
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

/** Confirmation dialog. `onConfirm` may be async; the dialog stays open (busy) until it settles. */
export function ConfirmDialog({ open, onClose, onConfirm, title, message, confirmLabel = "Delete", tone = "danger", children }) {
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    setBusy(true);
    try {
      await onConfirm();
      onClose();
    } catch {
      // the caller shows the error; keep the dialog open
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onClose={busy ? () => {} : onClose}
      size="sm"
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant={tone === "danger" ? "danger" : "primary"} onClick={confirm} loading={busy}>{confirmLabel}</Button>
        </>
      }
    >
      <div className="flex gap-3">
        {tone === "danger" && <AlertTriangle className="mt-0.5 size-5 shrink-0 text-bad" />}
        <div className="min-w-0 flex-1 text-sm leading-relaxed text-ink-2">
          {message}
          {children}
        </div>
      </div>
    </Modal>
  );
}

/** Anchored dropdown panel. */
export function Dropdown({ trigger, children, align = "right", width = "w-64", open, onOpenChange }) {
  const ref = useRef(null);
  useDismiss(ref, open, () => onOpenChange(false));
  return (
    <div ref={ref} className="relative">
      {trigger}
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98, transition: { duration: 0.12 } }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            className={cx("glass-strong absolute top-full z-50 mt-2 origin-top overflow-hidden rounded-2xl", align === "right" ? "right-0" : "left-0", width)}
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function MenuItem({ icon: Icon, children, onClick, tone, as: Tag = "button", ...props }) {
  return (
    <Tag
      type={Tag === "button" ? "button" : undefined}
      onClick={onClick}
      className={cx("flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm transition-colors hover:bg-white/[0.07]", tone === "danger" ? "text-[#ff8b8b]" : "text-ink-2 hover:text-ink")}
      {...props}
    >
      {Icon && <Icon className="size-4" />}
      {children}
    </Tag>
  );
}
