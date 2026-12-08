import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';

export type AdminConfigMode = 'env' | 'claimed' | 'unclaimed';
export type AdminRole = 'master_admin' | 'admin_manager';

interface AdminAuthResult {
  ok: boolean;
  role?: AdminRole;
  error?: string;
  unconfigured?: boolean;
  managerUnconfigured?: boolean;
}

interface AdminAuthContextValue {
  token: string | null;
  adminEmail: string | null;
  adminRole: AdminRole | null;
  isMasterAdmin: boolean;
  isAdminManager: boolean;
  isAuthenticated: boolean;
  mode: AdminConfigMode;
  hasManagers: boolean;
  loadingStatus: boolean;
  refreshStatus: (overrideToken?: string | null) => Promise<void>;
  loginAdmin: (email: string, secret: string, expectedRole?: AdminRole) => Promise<AdminAuthResult>;
  setupAdmin: (email: string, secret: string) => Promise<AdminAuthResult>;
  logoutAdmin: () => Promise<void>;
  adminFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

const AdminAuthContext = createContext<AdminAuthContextValue | null>(null);

export function AdminAuthProvider({ children }: { children: React.ReactNode }) {
  // Admin session token is held strictly in React memory (never localStorage/sessionStorage)
  const [token, setToken] = useState<string | null>(null);
  const [adminEmail, setAdminEmail] = useState<string | null>(null);
  const [adminRole, setAdminRole] = useState<AdminRole | null>(null);
  const [mode, setMode] = useState<AdminConfigMode>('unclaimed');
  const [hasManagers, setHasManagers] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState(true);

  const refreshStatus = useCallback(
    async (overrideToken?: string | null) => {
      const activeToken = overrideToken !== undefined ? overrideToken : token;
      try {
        const headers: Record<string, string> = {};
        if (activeToken) {
          headers.Authorization = `Bearer ${activeToken}`;
        }
        const res = await fetch('/api/admin/auth/status', { headers });
        if (res.ok) {
          const data = await res.json();
          setMode(data.mode || (data.configured ? 'claimed' : 'unclaimed'));
          setHasManagers(Boolean(data.hasManagers));
          if (data.authenticated && activeToken) {
            setAdminEmail(data.adminEmail || null);
            setAdminRole(data.role === 'admin_manager' ? 'admin_manager' : 'master_admin');
          } else {
            setToken(null);
            setAdminEmail(null);
            setAdminRole(null);
          }
        }
      } catch (err) {
        console.warn('Admin status check error:', err);
      } finally {
        setLoadingStatus(false);
      }
    },
    [token]
  );

  useEffect(() => {
    refreshStatus(null);
    // Intentionally run once on initial mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loginAdmin = useCallback(
    async (email: string, secret: string, expectedRole?: AdminRole): Promise<AdminAuthResult> => {
      try {
        const res = await fetch('/api/admin/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: email.trim(),
            password: secret.trim(),
            pin: secret.trim(),
            ...(expectedRole ? { role: expectedRole } : {}),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (data?.code === 'ADMIN_UNCONFIGURED') {
            setMode('unclaimed');
            return { ok: false, unconfigured: true, error: data.error };
          }
          if (data?.code === 'MANAGER_UNCONFIGURED') {
            setHasManagers(false);
            return { ok: false, managerUnconfigured: true, error: data.error };
          }
          return { ok: false, error: data?.error || 'Invalid admin email or password.' };
        }

        const resolvedRole: AdminRole =
          data.role === 'admin_manager' ? 'admin_manager' : 'master_admin';

        setToken(data.token);
        setAdminEmail(data.email);
        setAdminRole(resolvedRole);
        if (resolvedRole === 'master_admin') {
          setMode((prev) => (prev === 'unclaimed' ? 'claimed' : prev));
        } else {
          setHasManagers(true);
        }
        return { ok: true, role: resolvedRole };
      } catch {
        return { ok: false, error: 'Unable to reach verification server.' };
      }
    },
    []
  );

  const setupAdmin = useCallback(async (email: string, secret: string): Promise<AdminAuthResult> => {
    try {
      const res = await fetch('/api/admin/auth/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim(),
          password: secret.trim(),
          pin: secret.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { ok: false, error: data?.error || 'Failed to configure Master Admin credentials.' };
      }

      setToken(data.token);
      setAdminEmail(data.email);
      setAdminRole('master_admin');
      setMode('claimed');
      return { ok: true, role: 'master_admin' };
    } catch {
      return { ok: false, error: 'Unable to reach setup server.' };
    }
  }, []);

  const logoutAdmin = useCallback(async () => {
    const activeToken = token;
    setToken(null);
    setAdminEmail(null);
    setAdminRole(null);
    if (activeToken) {
      try {
        await fetch('/api/admin/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${activeToken}` },
        });
      } catch {
        // Ignore network errors on logout
      }
    }
  }, [token]);

  const adminFetch = useCallback(
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const headers = new Headers(init.headers || {});
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
      if (!headers.has('Content-Type') && init.body && typeof init.body === 'string') {
        headers.set('Content-Type', 'application/json');
      }
      const res = await fetch(input, { ...init, headers });
      if (res.status === 401) {
        setToken(null);
        setAdminEmail(null);
        setAdminRole(null);
      }
      return res;
    },
    [token]
  );

  const isAuthenticated = Boolean(token && adminEmail && adminRole);

  return (
    <AdminAuthContext.Provider
      value={{
        token,
        adminEmail,
        adminRole,
        isMasterAdmin: isAuthenticated && adminRole === 'master_admin',
        isAdminManager: isAuthenticated && adminRole === 'admin_manager',
        isAuthenticated,
        mode,
        hasManagers,
        loadingStatus,
        refreshStatus,
        loginAdmin,
        setupAdmin,
        logoutAdmin,
        adminFetch,
      }}
    >
      {children}
    </AdminAuthContext.Provider>
  );
}

export function useAdminAuth() {
  const ctx = useContext(AdminAuthContext);
  if (!ctx) {
    throw new Error('useAdminAuth must be used within AdminAuthProvider');
  }
  return ctx;
}
