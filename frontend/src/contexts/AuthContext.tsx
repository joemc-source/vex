import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch, onUnauthorized } from '../lib/api';
import type { AuthUser } from '../types';

export interface LoginResult {
  user?: AuthUser;
  requiresTotp?: boolean;
  challengeToken?: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  refreshUser: () => Promise<void>;
  login: (username: string, password: string) => Promise<LoginResult>;
  verifyTotpLogin: (
    challengeToken: string | null,
    code: string
  ) => Promise<{ user: AuthUser; usedRecoveryCode?: boolean }>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshUser = useCallback(async () => {
    try {
      const res = await apiFetch<{ user: AuthUser }>('/api/auth/me');
      setUser(res.user);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshUser();
  }, [refreshUser]);

  useEffect(() => {
    return onUnauthorized(() => {
      setUser(null);
    });
  }, []);

  const login = useCallback(async (username: string, password: string): Promise<LoginResult> => {
    const res = await apiFetch<LoginResult>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    if (res.user) {
      setUser(res.user);
    }
    return res;
  }, []);

  const verifyTotpLogin = useCallback(async (challengeToken: string | null, code: string) => {
    const res = await apiFetch<{ user: AuthUser; usedRecoveryCode?: boolean }>(
      '/api/auth/login/totp',
      {
        method: 'POST',
        body: JSON.stringify(challengeToken ? { challengeToken, code } : { code }),
      }
    );
    setUser(res.user);
    return res;
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } finally {
      setUser(null);
    }
  }, []);

  return (
    <AuthContext.Provider value={{ user, loading, refreshUser, login, verifyTotpLogin, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
