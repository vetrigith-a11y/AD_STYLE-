import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api } from "./api.js";

const StoreContext = createContext({ settings: null, reload: () => {} });

/** Store settings (name, logo, background, thresholds) shared by the layout and pages. */
export function StoreProvider({ children }) {
  const [settings, setSettings] = useState(null);
  const reload = useCallback(() => api.get("/settings").then((data) => setSettings(data.settings)).catch(() => {}), []);
  useEffect(() => {
    reload();
  }, [reload]);
  return <StoreContext.Provider value={{ settings, reload, setSettings }}>{children}</StoreContext.Provider>;
}

export const useStore = () => useContext(StoreContext);
