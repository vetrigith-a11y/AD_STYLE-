import { AlertTriangle, Bell, CheckCheck, KeyRound, Loader2, LogOut, Menu, MessageSquareQuote, PackageX, Search, Settings, ShoppingBag, User, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../../lib/api.js";
import { useAuth } from "../../lib/auth.jsx";
import { greeting, timeAgo, titleCase } from "../../lib/format.js";
import { useDebounced, useDismiss } from "../../lib/hooks.js";
import { Dropdown, MenuItem } from "../ui/overlays.jsx";
import { cx, IconButton, StatusBadge, Thumb } from "../ui/primitives.jsx";
import { Avatar } from "./Sidebar.jsx";

const NOTIFICATION_ICONS = { order: ShoppingBag, "low-stock": AlertTriangle, "out-of-stock": PackageX, review: MessageSquareQuote };

function GlobalSearch() {
  const navigate = useNavigate();
  const ref = useRef(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState(null);
  const [loading, setLoading] = useState(false);
  const debounced = useDebounced(query.trim(), 250);
  useDismiss(ref, open, () => setOpen(false));

  useEffect(() => {
    if (debounced.length < 2) {
      setResults(null);
      return undefined;
    }
    let active = true;
    setLoading(true);
    Promise.all([
      api.get("/products", { search: debounced, limit: 4 }),
      api.get("/orders", { search: debounced, limit: 4 }),
      api.get("/customers", { search: debounced, limit: 4 }),
    ])
      .then(([products, orders, customers]) => active && setResults({ products: products.items, orders: orders.items, customers: customers.items }))
      .catch(() => active && setResults({ products: [], orders: [], customers: [] }))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [debounced]);

  const go = (path) => {
    setOpen(false);
    setQuery("");
    navigate(path);
  };
  const empty = results && !results.products.length && !results.orders.length && !results.customers.length;

  return (
    <div ref={ref} className="relative w-full max-w-md">
      <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
      <input
        type="search"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        placeholder="Search products, orders, customers…"
        className="field h-11 rounded-2xl bg-black/25 pl-10"
        aria-label="Search the store"
      />
      {loading && <Loader2 className="absolute right-3.5 top-1/2 size-4 -translate-y-1/2 animate-spin text-ink-3" />}
      {open && results && (
        <div className="glass-strong absolute left-0 right-0 top-full z-50 mt-2 max-h-[70vh] overflow-y-auto rounded-2xl py-2">
          {empty && <p className="px-4 py-6 text-center text-sm text-ink-3">No matches for “{debounced}”.</p>}
          {results.products.length > 0 && <p className="px-4 pb-1 pt-2 text-[10px] font-semibold tracking-wider text-ink-3 uppercase">Products</p>}
          {results.products.map((product) => (
            <button key={product._id} type="button" onClick={() => go(`/products/${product._id}`)} className="flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-white/[0.06]">
              <Thumb src={product.image} className="size-8 rounded-lg" />
              <span className="min-w-0 flex-1 truncate text-sm text-ink">{product.name}</span>
              <span className="text-xs text-ink-3">{product.sku}</span>
            </button>
          ))}
          {results.orders.length > 0 && <p className="px-4 pb-1 pt-3 text-[10px] font-semibold tracking-wider text-ink-3 uppercase">Orders</p>}
          {results.orders.map((order) => (
            <button key={order._id} type="button" onClick={() => go(`/orders/${order._id}`)} className="flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-white/[0.06]">
              <ShoppingBag className="size-4 text-ink-3" />
              <span className="min-w-0 flex-1 truncate text-sm text-ink">
                {order.orderNumber} · {order.customerSnapshot.name}
              </span>
              <StatusBadge status={order.status} />
            </button>
          ))}
          {results.customers.length > 0 && <p className="px-4 pb-1 pt-3 text-[10px] font-semibold tracking-wider text-ink-3 uppercase">Customers</p>}
          {results.customers.map((customer) => (
            <button key={customer._id} type="button" onClick={() => go(`/customers/${customer._id}`)} className="flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-white/[0.06]">
              <Users className="size-4 text-ink-3" />
              <span className="min-w-0 flex-1 truncate text-sm text-ink">{customer.name}</span>
              <span className="truncate text-xs text-ink-3">{customer.email}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Notifications() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState({ unread: 0, items: [] });

  const load = useCallback(() => api.get("/notifications").then(setData).catch(() => {}), []);
  useEffect(() => {
    load();
    const timer = setInterval(load, 60000);
    return () => clearInterval(timer);
  }, [load]);

  const openItem = async (item) => {
    setOpen(false);
    if (!item.read) {
      setData((current) => ({ unread: Math.max(0, current.unread - 1), items: current.items.map((entry) => (entry._id === item._id ? { ...entry, read: true } : entry)) }));
      api.post(`/notifications/${item._id}/read`).catch(() => {});
    }
    if (item.link) navigate(item.link);
  };

  const readAll = async () => {
    await api.post("/notifications/read-all").catch(() => {});
    setData((current) => ({ unread: 0, items: current.items.map((item) => ({ ...item, read: true })) }));
  };

  return (
    <Dropdown
      open={open}
      onOpenChange={setOpen}
      width="w-[min(360px,calc(100vw-32px))]"
      trigger={<IconButton icon={Bell} label={`Notifications (${data.unread} unread)`} badge={data.unread} onClick={() => setOpen((value) => !value)} className="bg-white/[0.05] ring-1 ring-white/10" />}
    >
      <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-3">
        <p className="text-sm font-semibold text-ink">Notifications</p>
        {data.unread > 0 && (
          <button type="button" onClick={readAll} className="inline-flex items-center gap-1 text-xs text-accent-2 hover:text-accent">
            <CheckCheck className="size-3.5" /> Mark all read
          </button>
        )}
      </div>
      <div className="max-h-[60vh] overflow-y-auto">
        {data.items.length === 0 && <p className="px-4 py-10 text-center text-sm text-ink-3">You're all caught up. New orders, stock alerts and reviews will appear here.</p>}
        {data.items.map((item) => {
          const Icon = NOTIFICATION_ICONS[item.type] || Bell;
          return (
            <button key={item._id} type="button" onClick={() => openItem(item)} className={cx("flex w-full gap-3 px-4 py-3 text-left transition hover:bg-white/[0.05]", !item.read && "bg-accent/[0.06]")}>
              <span className={cx("mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl", item.type === "order" ? "bg-accent/15 text-accent-2" : item.type === "review" ? "bg-info/15 text-[#9cc4ff]" : "bg-warn/15 text-[#ffd27a]")}>
                <Icon className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-sm font-medium text-ink">
                  {item.title}
                  {!item.read && <span className="size-1.5 rounded-full bg-accent" />}
                </span>
                <span className="block truncate text-xs text-ink-2">{item.message}</span>
                <span className="mt-0.5 block text-[11px] text-ink-3">{timeAgo(item.createdAt)}</span>
              </span>
            </button>
          );
        })}
      </div>
    </Dropdown>
  );
}

function ProfileMenu() {
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  return (
    <Dropdown
      open={open}
      onOpenChange={setOpen}
      trigger={
        <button type="button" onClick={() => setOpen((value) => !value)} className="flex items-center gap-2.5 rounded-2xl bg-white/[0.05] py-1 pl-1 pr-1 ring-1 ring-white/10 transition hover:bg-white/[0.09] sm:pr-3" aria-haspopup="menu" aria-expanded={open}>
          <Avatar user={user} size="size-9" />
          <span className="hidden text-left leading-tight sm:block">
            <span className="block max-w-32 truncate text-sm font-semibold text-ink">{user?.name}</span>
            <span className="block text-[11px] text-ink-3">{titleCase(user?.role)}</span>
          </span>
        </button>
      }
    >
      <div className="border-b border-white/[0.07] px-4 py-3">
        <p className="truncate text-sm font-semibold text-ink">{user?.name}</p>
        <p className="truncate text-xs text-ink-3">{user?.email || `@${user?.username}`}</p>
      </div>
      <div className="py-1" role="menu">
        <MenuItem as={Link} to="/settings?tab=profile" icon={User} onClick={() => setOpen(false)}>My profile</MenuItem>
        <MenuItem as={Link} to="/settings?tab=security" icon={KeyRound} onClick={() => setOpen(false)}>Change password</MenuItem>
        <MenuItem as={Link} to="/settings" icon={Settings} onClick={() => setOpen(false)}>Store settings</MenuItem>
      </div>
      <div className="border-t border-white/[0.07] py-1">
        <MenuItem icon={LogOut} tone="danger" onClick={logout}>Log out</MenuItem>
      </div>
    </Dropdown>
  );
}

export default function Header({ onMenu }) {
  const { user, logout } = useAuth();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);
  const firstName = (user?.name || "Admin").split(" ")[0];

  return (
    <header className="no-print mb-6 flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
      <div className="flex items-center gap-3">
        <IconButton icon={Menu} label="Open menu" onClick={onMenu} className="bg-white/[0.05] ring-1 ring-white/10 lg:hidden" />
        <div className="min-w-0">
          <p className="truncate text-xl font-semibold text-ink sm:text-2xl">
            {greeting(now.getHours())}, <span className="text-gradient">{firstName}</span>
          </p>
          <p className="text-xs text-ink-3 sm:text-sm">{now.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</p>
        </div>
      </div>
      <div className="flex items-center gap-2 sm:gap-3">
        <GlobalSearch />
        <Notifications />
        <ProfileMenu />
        <IconButton icon={LogOut} label="Log out" onClick={logout} className="hidden bg-white/[0.05] ring-1 ring-white/10 hover:bg-bad/15 hover:text-[#ff8b8b] sm:grid" />
      </div>
    </header>
  );
}
