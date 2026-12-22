import { motion } from "framer-motion";
import { useEffect, useState } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { StoreProvider, useStore } from "../../lib/store.jsx";
import { cx } from "../ui/primitives.jsx";
import Background from "./Background.jsx";
import Header from "./Header.jsx";
import Sidebar, { MobileDrawer } from "./Sidebar.jsx";

const COLLAPSE_KEY = "ads-admin-sidebar-collapsed";

function readCollapsed() {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === "1";
  } catch {
    return false;
  }
}

function Shell() {
  const { settings } = useStore();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [drawer, setDrawer] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0");
    } catch {
      // storage unavailable: the preference just isn't remembered
    }
  }, [collapsed]);

  useEffect(() => {
    setDrawer(false);
    window.scrollTo({ top: 0 });
  }, [location.pathname]);

  return (
    <div className="min-h-dvh">
      <Background image={settings?.dashboardBackground} />
      <Sidebar collapsed={collapsed} onToggle={() => setCollapsed((value) => !value)} store={settings} />
      <MobileDrawer open={drawer} onClose={() => setDrawer(false)} store={settings} />
      <main className={cx("min-w-0 px-4 pb-10 pt-4 transition-[padding] duration-300 sm:px-6 lg:pr-8 lg:pt-6", collapsed ? "lg:pl-[128px]" : "lg:pl-[312px]")}>
        <div className="mx-auto max-w-[1500px]">
          <Header onMenu={() => setDrawer(true)} />
          <motion.div key={location.pathname} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.16, ease: "easeOut" }}>
            <Outlet />
          </motion.div>
        </div>
      </main>
    </div>
  );
}

export default function Layout() {
  return (
    <StoreProvider>
      <Shell />
    </StoreProvider>
  );
}
