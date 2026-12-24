'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { ApiClientError, apiFetch, clearSessionHint } from './api-client';

export interface SessionUser {
  userId: string;
  email: string;
  role: 'user' | 'admin';
}

interface AuthContextValue {
  user: SessionUser | null;
  loading: boolean;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  login: (email: string, password: string) => Promise<void>;
  signup: (email: string, password: string, fullName?: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');

  const refreshSession = useCallback(async () => {
    try {
      const res = await apiFetch<{ user: SessionUser }>('/auth/me');
      setUser(res.user);
    } catch (error) {
      if (error instanceof ApiClientError && error.statusCode === 401) clearSessionHint();
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const savedTheme =
      typeof window !== 'undefined' ? window.localStorage.getItem('pt_theme') : null;
    if (savedTheme === 'dark') {
      setTheme('dark');
      document.documentElement.classList.add('dark');
    }
    void refreshSession();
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
    const res = await apiFetch<{ user: SessionUser }>('/auth/local/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    setUser(res.user);
  }, []);

  const signup = useCallback(async (email: string, password: string, fullName?: string) => {
    const res = await apiFetch<{ user: SessionUser }>('/auth/local/signup', {
      method: 'POST',
      body: JSON.stringify({ email, password, fullName }),
    });
    setUser(res.user);
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiFetch('/auth/logout', { method: 'POST' });
    } catch {
      // Clear client state even if the network request fails.
    }
    clearSessionHint();
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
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
