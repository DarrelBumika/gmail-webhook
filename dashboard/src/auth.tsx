import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { api } from './lib/api';

interface AuthContextValue {
  authenticated: boolean | null;
  login: (password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;

    fetch('/dashboard/api/session', { credentials: 'same-origin' })
      .then((response) => response.json())
      .then((payload: { authenticated?: boolean }) => {
        if (!cancelled) setAuthenticated(Boolean(payload.authenticated));
      })
      .catch(() => {
        if (!cancelled) setAuthenticated(false);
      });

    const onUnauthorized = () => setAuthenticated(false);
    window.addEventListener('dashboard:unauthorized', onUnauthorized);

    return () => {
      cancelled = true;
      window.removeEventListener('dashboard:unauthorized', onUnauthorized);
    };
  }, []);

  const login = useCallback(async (password: string) => {
    await api('/dashboard/api/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
    setAuthenticated(true);
  }, []);

  const logout = useCallback(async () => {
    await api('/dashboard/api/logout', { method: 'POST' });
    setAuthenticated(false);
  }, []);

  const value = useMemo(
    () => ({ authenticated, login, logout }),
    [authenticated, login, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { authenticated } = useAuth();
  const location = useLocation();

  if (authenticated === null) {
    return <p className="empty">Loading…</p>;
  }

  if (!authenticated) {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }

  return <>{children}</>;
}
