import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from "react";
import * as authApi from "../api/auth";
import { getToken, setToken as persistToken } from "../api/client";
import { CurrentUser } from "../api/types";

interface AuthState {
  user: CurrentUser | null;
  loading: boolean;
  /** Guarda el token que devolvió el segundo paso del login y carga el usuario. */
  completeLogin: (token: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!getToken()) {
      setLoading(false);
      return;
    }
    authApi
      .me()
      .then(setUser)
      .catch(() => persistToken(null))
      .finally(() => setLoading(false));
  }, []);

  const completeLogin = useCallback(async (token: string) => {
    persistToken(token);
    const currentUser = await authApi.me();
    setUser(currentUser);
  }, []);

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } catch {
      // igual cerramos localmente aunque el servidor no responda
    }
    persistToken(null);
    setUser(null);
  }, []);

  return <AuthContext.Provider value={{ user, loading, completeLogin, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth debe usarse dentro de <AuthProvider>");
  return ctx;
}
