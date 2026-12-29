import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api, setUnauthorizedHandler } from "./api.js";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState({ status: "loading", user: null, permissions: [] });

  const refresh = useCallback(async () => {
    try {
      const data = await api.get("/auth/session");
      setSession(data.signedIn
        ? { status: "signed-in", user: data.user, permissions: data.permissions, passwordHint: data.passwordHint }
        : { status: "signed-out", user: null, permissions: [] });
    } catch {
      setSession({ status: "signed-out", user: null, permissions: [] });
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => setSession({ status: "signed-out", user: null, permissions: [] }));
    refresh();
  }, [refresh]);

  const login = useCallback(async (email, password) => {
    const data = await api.post("/auth/login", { login: email, password });
    setSession({ status: "signed-in", user: data.user, permissions: data.permissions, passwordHint: data.passwordHint });
  }, []);

  const logout = useCallback(async () => {
    await api.post("/auth/logout").catch(() => {});
    api.clearCache();
    setSession({ status: "signed-out", user: null, permissions: [] });
  }, []);

  const value = useMemo(() => ({
    ...session,
    can: (permission) => session.permissions.includes(permission),
    login,
    logout,
    refresh,
    setUser: (user) => setSession((current) => ({ ...current, user })),
  }), [session, login, logout, refresh]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
