'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  AUTH_SESSION_INVALID_EVENT,
  ApiClientError,
  apiFetch,
  getStoredToken,
  setStoredToken,
} from './api-client';

export interface SessionUser {
  userId: string;
  email: string;
  role: 'user' | 'admin';
}

interface AuthContextValue {
  user: SessionUser | null;
  token: string | null;
  loading: boolean;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  login: (email: string, password: string) => Promise<void>;
  signup: (email: string, password: string, fullName?: string) => Promise<void>;
  logout: () => void;
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');

  const refreshSession = useCallback(async () => {
    const stored = getStoredToken();
    if (!stored) {
      setUser(null);
      setToken(null);
      setLoading(false);
      return;
    }

    try {
      const res = await apiFetch<{ user: SessionUser }>('/auth/me', { token: stored });
      setUser(res.user);
      setToken(stored);
    } catch (error) {
      if (error instanceof ApiClientError && error.statusCode === 401) setStoredToken(null);
      setUser(null);
      setToken(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const handleInvalidSession = () => {
      setUser(null);
      setToken(null);
      setLoading(false);
    };
    window.addEventListener(AUTH_SESSION_INVALID_EVENT, handleInvalidSession);
    const savedTheme =
      typeof window !== 'undefined' ? window.localStorage.getItem('pt_theme') : null;
    if (savedTheme === 'dark') {
      setTheme('dark');
      document.documentElement.classList.add('dark');
    }
    void refreshSession();
    return () => window.removeEventListener(AUTH_SESSION_INVALID_EVENT, handleInvalidSession);
  }, [refreshSession]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === 'light' ? 'dark' : 'light';
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('pt_theme', next);
        document.documentElement.classList.toggle('dark', next === 'dark');
      }
      return next;
    });
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const res = await apiFetch<{ user: SessionUser; accessToken: string }>('/auth/local/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    setStoredToken(res.accessToken);
    setToken(res.accessToken);
    setUser(res.user);
  }, []);

  const signup = useCallback(async (email: string, password: string, fullName?: string) => {
    const res = await apiFetch<{ user: SessionUser; accessToken: string }>('/auth/local/signup', {
      method: 'POST',
      body: JSON.stringify({ email, password, fullName }),
    });
    setStoredToken(res.accessToken);
    setToken(res.accessToken);
    setUser(res.user);
  }, []);

  const logout = useCallback(() => {
    setStoredToken(null);
    setToken(null);
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        loading,
        theme,
        toggleTheme,
        login,
        signup,
        logout,
        refreshSession,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
