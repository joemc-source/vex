import React, { useEffect, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, KeyRound, LogOut, ShieldCheck, Smartphone } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { ApiError, apiFetch } from '../lib/api';
import { APP_VERSION } from '../lib/version';
import { Button, Card, Input, VexLogo, useToast } from '../components/ui';

export function LoginPage() {
  const { user, loading: authLoading, login, verifyTotpLogin, logout, refreshUser } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { toast } = useToast();

  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // TOTP two-step login state
  const [totpChallenge, setTotpChallenge] = useState<string | null>(null);
  const [totpFromCookie, setTotpFromCookie] = useState(false);
  const [totpCode, setTotpCode] = useState('');

  // OIDC SSO config
  const [oidcConfig, setOidcConfig] = useState<{ enabled: boolean; providerName: string }>({
    enabled: false,
    providerName: 'Single Sign-On',
  });

  // Forced password change state
  const [currentPassword, setCurrentPassword] = useState('');
  const [capturedCurrentPassword, setCapturedCurrentPassword] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  useEffect(() => {
    const errParam = searchParams.get('error');
    const totpParam = searchParams.get('totp');
    if (errParam || totpParam) {
      if (errParam) setError(errParam);
      if (totpParam === '1') {
        setTotpFromCookie(true);
        setTotpChallenge(null);
      }
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    let active = true;
    apiFetch<{ enabled: boolean; providerName: string }>('/api/auth/oidc/config')
      .then((cfg) => {
        if (active) setOidcConfig(cfg);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!user) {
      setCurrentPassword('');
      setCapturedCurrentPassword(false);
    }
  }, [user]);

  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-app)] text-xs text-[var(--text-muted)]">
        Loading Vex...
      </div>
    );
  }

  if (user && !user.mustChangePassword) {
    return <Navigate to="/" replace />;
  }

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const result = await login(username, password);
      if (result.requiresTotp && result.challengeToken) {
        setTotpChallenge(result.challengeToken);
        setTotpCode('');
        return;
      }
      if (result.user?.mustChangePassword) {
        setCurrentPassword(password);
        setCapturedCurrentPassword(true);
        setPassword('');
      } else {
        navigate('/', { replace: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!totpChallenge && !totpFromCookie) return;
    setLoading(true);
    setError(null);
    try {
      const res = await verifyTotpLogin(totpChallenge, totpCode);
      if (res.usedRecoveryCode) {
        toast('Signed in with a one-time recovery code', 'info');
      }
      if (res.user.mustChangePassword) {
        setCurrentPassword(password);
        setCapturedCurrentPassword(Boolean(password));
        setPassword('');
        setTotpChallenge(null);
        setTotpFromCookie(false);
      } else {
        navigate('/', { replace: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    } finally {
      setLoading(false);
    }
  };

  const handleForceChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPassword) {
      setError('Current password is required');
      return;
    }
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      await apiFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      await refreshUser();
      toast('Password updated successfully', 'success');
      navigate('/', { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.message.toLowerCase().includes('current password')) {
        setCapturedCurrentPassword(false);
        setCurrentPassword('');
      }
      setError(err instanceof Error ? err.message : 'Failed to change password');
    } finally {
      setLoading(false);
    }
  };

  const handleSignOut = async () => {
    setLoading(true);
    setError(null);
    try {
      await logout();
      setCurrentPassword('');
      setCapturedCurrentPassword(false);
      setNewPassword('');
      setConfirmPassword('');
      setPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to sign out');
    } finally {
      setLoading(false);
    }
  };

  const showForceChange = Boolean(user?.mustChangePassword);
  const showTotpStep = Boolean(totpChallenge || totpFromCookie);

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg-app)] p-4">
      <div className="w-full max-w-sm space-y-6">
        <div className="flex flex-col items-center text-center">
          <VexLogo size={44} />
          <h1 className="mt-4 text-2xl font-bold tracking-tight text-[var(--text-primary)]">
            {showForceChange
              ? 'Set New Password'
              : showTotpStep
                ? 'Two-Factor Verification'
                : 'Sign in to Vex'}
          </h1>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            {showForceChange
              ? 'Your account requires a password update before continuing.'
              : showTotpStep
                ? 'Enter the 6-digit code from your authenticator app or a recovery code.'
                : 'Modern Proxmox VE Control Plane'}
          </p>
        </div>

        <Card padding="p-6">
          {error && (
            <div className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
              {error}
            </div>
          )}

          {showForceChange ? (
            <form onSubmit={handleForceChange} className="space-y-4">
              <div className="flex items-center gap-2 rounded-lg bg-[var(--accent-soft)] px-3 py-2 text-xs text-[var(--accent)]">
                <ShieldCheck className="h-4 w-4 shrink-0" />
                <span>
                  First-login security requirement{user ? ` (${user.username})` : ''}
                </span>
              </div>
              {!capturedCurrentPassword && (
                <Input
                  label="Current Password"
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  autoComplete="current-password"
                  autoFocus
                  required
                />
              )}
              <Input
                label="New Password"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
                autoFocus={capturedCurrentPassword}
                minLength={8}
                required
              />
              <Input
                label="Confirm New Password"
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
                minLength={8}
                required
              />
              <Button type="submit" variant="primary" className="w-full" loading={loading}>
                Update Password & Continue
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="w-full"
                onClick={handleSignOut}
                disabled={loading}
              >
                <LogOut className="h-4 w-4" />
                Sign out
              </Button>
            </form>
          ) : showTotpStep ? (
            <form onSubmit={handleVerifyTotp} className="space-y-4">
              <div className="flex items-center gap-2 rounded-lg bg-[var(--accent-soft)] px-3 py-2 text-xs text-[var(--accent)]">
                <Smartphone className="h-4 w-4 shrink-0" />
                <span>Authenticator or 8-character recovery code</span>
              </div>
              <Input
                label="Verification Code"
                placeholder="123456 or XXXX-XXXX"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                autoComplete="one-time-code"
                autoFocus
                required
              />
              <Button type="submit" variant="primary" className="w-full" loading={loading}>
                Verify & Sign In
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="w-full"
                onClick={() => {
                  setTotpChallenge(null);
                  setTotpFromCookie(false);
                  setTotpCode('');
                  setError(null);
                }}
              >
                <ArrowLeft className="h-4 w-4" /> Back to Sign In
              </Button>
            </form>
          ) : (
            <div className="space-y-4">
              <form onSubmit={handleLogin} className="space-y-4">
                <Input
                  label="Username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="username"
                  autoFocus
                  required
                />
                <Input
                  label="Password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  required
                />
                <Button type="submit" variant="primary" className="w-full" loading={loading}>
                  Sign In
                </Button>
              </form>

              {oidcConfig.enabled && (
                <>
                  <div className="relative flex items-center py-1">
                    <div className="flex-grow border-t border-[var(--border-subtle)]" />
                    <span className="mx-3 shrink text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                      or
                    </span>
                    <div className="flex-grow border-t border-[var(--border-subtle)]" />
                  </div>
                  <a
                    href="/api/auth/oidc/login"
                    className="flex w-full items-center justify-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                  >
                    <KeyRound className="h-3.5 w-3.5 text-[var(--accent)]" />
                    Sign in with {oidcConfig.providerName}
                  </a>
                </>
              )}
            </div>
          )}
        </Card>

        <div className="text-center font-mono-code text-[11px] text-[var(--text-muted)]">
          Vex v{APP_VERSION}
        </div>
      </div>
    </div>
  );
}
