import { AnimatePresence, motion } from "framer-motion";
import {
  BarChart3, Boxes, ChevronsLeft, Database, FileBarChart, Globe, Image, LayoutDashboard, LogOut, MessageSquareQuote,
  Settings, Shirt, ShoppingBag, Tags, TicketPercent, Users, X,
} from "lucide-react";
import { NavLink } from "react-router-dom";
import { useAuth } from "../../lib/auth.jsx";
import { titleCase } from "../../lib/format.js";
import { cx } from "../ui/primitives.jsx";

export const NAV = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, end: true },
  { to: "/products", label: "Products", icon: Shirt },
  { to: "/categories", label: "Categories", icon: Tags },
  { to: "/orders", label: "Orders", icon: ShoppingBag },
  { to: "/customers", label: "Customers", icon: Users },
  { to: "/inventory", label: "Inventory", icon: Boxes },
  { to: "/sigma", label: "Products & Stock", icon: Database },
  { to: "/website", label: "Website", icon: Globe },
  { to: "/analytics", label: "Sales Analytics", icon: BarChart3 },
  { to: "/coupons", label: "Coupons & Offers", icon: TicketPercent },
  { to: "/banners", label: "Banners", icon: Image },
  { to: "/reviews", label: "Reviews", icon: MessageSquareQuote },
  { to: "/reports", label: "Reports", icon: FileBarChart, permission: "reports:read" },
  { to: "/settings", label: "Settings", icon: Settings },
];

export function Avatar({ user, size = "size-9" }) {
  const initials = (user?.name || "A").split(/\s+/).map((part) => part[0]).slice(0, 2).join("").toUpperCase();
  if (user?.avatar) return <img src={user.avatar} alt="" className={cx(size, "shrink-0 rounded-full object-cover ring-2 ring-accent/40")} />;
  return (
    <span className={cx(size, "grid shrink-0 place-items-center rounded-full bg-gradient-to-br from-[#ffb15c] to-[#ff6514] text-xs font-bold text-white ring-2 ring-white/10")}>
      {initials}
    </span>
  );
}

function Brand({ collapsed, store }) {
  return (
    <div className={cx("flex items-center gap-3 px-2", collapsed && "justify-center px-0")}>
      {store?.logo ? (
        <img src={store.logo} alt="" className="size-10 shrink-0 rounded-2xl object-cover ring-1 ring-white/15" />
      ) : (
        <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-[#2a241f] to-[#141110] ring-1 ring-white/15">
          <span className="font-display text-base font-semibold text-gradient">AD</span>
        </span>
      )}
      {!collapsed && (
        <div className="min-w-0 leading-tight">
          <p className="font-display text-xl font-semibold tracking-[0.12em] text-ink">{(store?.storeName || "AD STYLE").toUpperCase()}</p>
          <p className="text-[10px] font-medium tracking-[0.28em] text-accent-2/80 uppercase">Admin Studio</p>
        </div>
      )}
    </div>
  );
}

function NavItems({ collapsed, onNavigate }) {
  const { can } = useAuth();
  return (
    <nav className="mt-8 flex-1 space-y-1 overflow-y-auto overflow-x-hidden pr-1" aria-label="Main">
      {NAV.filter((item) => !item.permission || can(item.permission)).map((item) => (
        <NavLink key={item.to} to={item.to} end={item.end} onClick={onNavigate} title={collapsed ? item.label : undefined} className="group relative block">
          {({ isActive }) => (
            <span className={cx("relative flex h-11 items-center gap-3 rounded-2xl px-3 text-sm font-medium transition-colors duration-200", collapsed && "justify-center px-0", isActive ? "text-white" : "text-ink-3 hover:text-ink")}>
              {isActive && (
                <motion.span layoutId="nav-active" className="absolute inset-0 rounded-2xl bg-gradient-to-r from-accent/25 via-accent/10 to-transparent ring-1 ring-accent/30" transition={{ type: "spring", stiffness: 380, damping: 32 }}>
                  <span className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-full bg-gradient-to-b from-[#ffb15c] to-[#ff6514] shadow-glow" />
                </motion.span>
              )}
              {!isActive && <span className="absolute inset-0 rounded-2xl bg-white/0 transition-colors duration-200 group-hover:bg-white/[0.05]" />}
              <item.icon className={cx("relative size-[18px] shrink-0 transition-transform duration-200 group-hover:scale-110", isActive && "text-accent-2")} />
              {!collapsed && <span className="relative truncate">{item.label}</span>}
            </span>
          )}
        </NavLink>
      ))}
    </nav>
  );
}

function Profile({ collapsed }) {
  const { user, logout } = useAuth();
  return (
    <div className={cx("mt-4 flex items-center gap-3 rounded-2xl bg-white/[0.04] p-2.5 ring-1 ring-white/[0.07]", collapsed && "flex-col p-2")}>
      <Avatar user={user} />
      {!collapsed && (
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-sm font-semibold text-ink">{user?.name}</p>
          <p className="truncate text-[11px] text-ink-3">{titleCase(user?.role)}</p>
        </div>
      )}
      <button type="button" onClick={logout} title="Log out" aria-label="Log out" className="grid size-8 place-items-center rounded-lg text-ink-3 transition hover:bg-bad/15 hover:text-[#ff8b8b]">
        <LogOut className="size-4" />
      </button>
    </div>
  );
}

export default function Sidebar({ collapsed, onToggle, store }) {
  return (
    <motion.aside
      animate={{ width: collapsed ? 88 : 272 }}
      transition={{ type: "spring", stiffness: 300, damping: 34 }}
      className="glass sheen no-print fixed inset-y-4 left-4 z-40 hidden flex-col rounded-[28px] p-4 lg:flex"
    >
      <Brand collapsed={collapsed} store={store} />
      <button
        type="button"
        onClick={onToggle}
        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        className="absolute -right-3 top-9 grid size-6 place-items-center rounded-full bg-[#1d1a17] text-ink-2 ring-1 ring-white/15 transition hover:text-accent-2"
      >
        <ChevronsLeft className={cx("size-3.5 transition-transform duration-300", collapsed && "rotate-180")} />
      </button>
      <NavItems collapsed={collapsed} />
      <Profile collapsed={collapsed} />
    </motion.aside>
  );
}

export function MobileDrawer({ open, onClose, store }) {
  return (
    <AnimatePresence>
      {open && (
        <div className="no-print fixed inset-0 z-[70] lg:hidden">
          <motion.div className="absolute inset-0 bg-black/60 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
          <motion.aside
            initial={{ x: "-105%" }}
            animate={{ x: 0 }}
            exit={{ x: "-105%" }}
            transition={{ type: "spring", stiffness: 340, damping: 36 }}
            className="glass-strong absolute inset-y-3 left-3 flex w-[min(290px,calc(100vw-24px))] flex-col rounded-[28px] p-4"
          >
            <div className="flex items-center justify-between">
              <Brand store={store} />
              <button type="button" onClick={onClose} aria-label="Close menu" className="grid size-9 place-items-center rounded-xl text-ink-2 hover:bg-white/10">
                <X className="size-5" />
              </button>
            </div>
            <NavItems onNavigate={onClose} />
            <Profile />
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}
