import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Edit2,
  Fingerprint,
  KeyRound,
  Link2,
  Plug,
  Plus,
  RotateCcw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Thermometer,
  Trash2,
  Unlink,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useCluster } from '../contexts/ClusterContext';
import { useTheme } from '../contexts/ThemeContext';
import { apiFetch } from '../lib/api';
import { APP_VERSION } from '../lib/version';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Input,
  Modal,
  Select,
  Switch,
  useToast,
} from '../components/ui';
import { ThemeSegmentedControl } from '../components/ui/ThemeSelector';
import type { Cluster, OidcSettings, UserRole } from '../types';

export function SettingsPage() {
  const { user, refreshUser } = useAuth();
  const { clusters, refreshClusters } = useCluster();
  const { theme, resolvedTheme } = useTheme();
  const { toast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const isAdmin = user?.role === 'admin';

  // Cluster add/edit state
  const [clusterModalOpen, setClusterModalOpen] = useState(false);
  const [editingCluster, setEditingCluster] = useState<Cluster | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Cluster | null>(null);
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('8006');
  const [tokenId, setTokenId] = useState('vex-admin@pve!admin');
  const [tokenSecret, setTokenSecret] = useState('');
  const [opTokenId, setOpTokenId] = useState('');
  const [opTokenSecret, setOpTokenSecret] = useState('');
  const [clearOpToken, setClearOpToken] = useState(false);
  const [roTokenId, setRoTokenId] = useState('');
  const [roTokenSecret, setRoTokenSecret] = useState('');
  const [clearRoToken, setClearRoToken] = useState(false);
  const [pamUsername, setPamUsername] = useState('root@pam');
  const [pamPassword, setPamPassword] = useState('');
  const [clearPamAuth, setClearPamAuth] = useState(false);
  const [sshUsername, setSshUsername] = useState('');
  const [sshPort, setSshPort] = useState('22');
  const [sshPrivateKey, setSshPrivateKey] = useState('');
  const [clearSshKey, setClearSshKey] = useState(false);
  const [verifySsl, setVerifySsl] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [resettingHostKeysId, setResettingHostKeysId] = useState<string | null>(null);

  // Password change state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwSaving, setPwSaving] = useState(false);

  // TOTP 2FA state
  const [totpSetupOpen, setTotpSetupOpen] = useState(false);
  const [totpSecret, setTotpSecret] = useState('');
  const [totpQrUrl, setTotpQrUrl] = useState('');
  const [totpVerifyCode, setTotpVerifyCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [totpDisableOpen, setTotpDisableOpen] = useState(false);
  const [totpDisablePassword, setTotpDisablePassword] = useState('');
  const [totpDisableCode, setTotpDisableCode] = useState('');
  const [totpBusy, setTotpBusy] = useState(false);

  // Public OIDC availability (for user SSO linking)
  const [publicOidc, setPublicOidc] = useState<{ enabled: boolean; providerName: string }>({
    enabled: false,
    providerName: 'Single Sign-On',
  });
  const [oidcLinkBusy, setOidcLinkBusy] = useState(false);

  // OIDC SSO state (admin only)
  const [oidc, setOidc] = useState<OidcSettings>({
    enabled: false,
    providerName: 'Single Sign-On',
    issuerUrl: '',
    clientId: '',
    hasClientSecret: false,
    redirectUri: '',
    scopes: 'openid profile email',
    autoProvision: false,
    defaultRole: 'viewer',
    adminGroup: '',
    groupsClaim: 'groups',
  });
  const [oidcSecretInput, setOidcSecretInput] = useState('');
  const [oidcSaving, setOidcSaving] = useState(false);

  useEffect(() => {
    const oidcResult = searchParams.get('oidc');
    const errParam = searchParams.get('error');
    if (oidcResult === 'linked') {
      toast('SSO account linked successfully', 'success');
      void refreshUser();
      setSearchParams({}, { replace: true });
    } else if (errParam) {
      toast(errParam, 'error');
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams, toast, refreshUser]);

  useEffect(() => {
    let active = true;
    apiFetch<{ enabled: boolean; providerName: string }>('/api/auth/oidc/config')
      .then((res) => {
        if (active) setPublicOidc(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    let active = true;
    apiFetch<{ oidc: OidcSettings }>('/api/settings/oidc')
      .then((res) => {
        if (active && res.oidc) setOidc(res.oidc);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isAdmin]);

  const openAddCluster = () => {
    setEditingCluster(null);
    setName('');
    setHost('');
    setPort('8006');
    setTokenId('vex-admin@pve!admin');
    setTokenSecret('');
    setOpTokenId('');
    setOpTokenSecret('');
    setClearOpToken(false);
    setRoTokenId('');
    setRoTokenSecret('');
    setClearRoToken(false);
    setPamUsername('root@pam');
    setPamPassword('');
    setClearPamAuth(false);
    setSshUsername('vex-sensors');
    setSshPort('22');
    setSshPrivateKey('');
    setClearSshKey(false);
    setVerifySsl(false);
    setClusterModalOpen(true);
  };

  const openEditCluster = (c: Cluster) => {
    setEditingCluster(c);
    setName(c.name);
    setHost(c.host ?? '');
    setPort(String(c.port ?? 8006));
    setTokenId(c.tokenId ?? '');
    setTokenSecret('');
    setOpTokenId(c.opTokenId ?? '');
    setOpTokenSecret('');
    setClearOpToken(false);
    setRoTokenId(c.roTokenId ?? '');
    setRoTokenSecret('');
    setClearRoToken(false);
    setPamUsername(c.pamUsername ?? 'root@pam');
    setPamPassword('');
    setClearPamAuth(false);
    setSshUsername(c.sshUsername ?? '');
    setSshPort(String(c.sshPort ?? 22));
    setSshPrivateKey('');
    setClearSshKey(false);
    setVerifySsl(c.verifySsl);
    setClusterModalOpen(true);
  };

  const handleSaveCluster = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (editingCluster) {
        await apiFetch(`/api/clusters/${editingCluster.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name,
            host,
            port: Number(port),
            tokenId,
            ...(tokenSecret.trim() ? { tokenSecret: tokenSecret.trim() } : {}),
            ...(clearOpToken
              ? { clearOpToken: true }
              : opTokenId.trim() || opTokenSecret.trim()
                ? {
                    opTokenId: opTokenId.trim(),
                    ...(opTokenSecret.trim() ? { opTokenSecret: opTokenSecret.trim() } : {}),
                  }
                : {}),
            ...(clearRoToken
              ? { clearRoToken: true }
              : roTokenId.trim() || roTokenSecret.trim()
                ? {
                    roTokenId: roTokenId.trim(),
                    ...(roTokenSecret.trim() ? { roTokenSecret: roTokenSecret.trim() } : {}),
                  }
                : {}),
            ...(clearPamAuth
              ? { clearPamAuth: true }
              : pamPassword
                ? { pamUsername: pamUsername.trim() || 'root@pam', pamPassword }
                : editingCluster.hasPamAuth && pamUsername.trim()
                  ? { pamUsername: pamUsername.trim() }
                  : {}),
            sshPort: Number(sshPort) || 22,
            ...(clearSshKey
              ? { clearSshKey: true }
              : {
                  sshUsername: sshUsername.trim(),
                  ...(sshPrivateKey.trim() ? { sshPrivateKey: sshPrivateKey.trim() } : {}),
                }),
            verifySsl,
          }),
        });
        toast(`Cluster '${name}' updated`, 'success');
      } else {
        await apiFetch('/api/clusters', {
          method: 'POST',
          body: JSON.stringify({
            name,
            host,
            port: Number(port),
            tokenId,
            tokenSecret,
            ...(opTokenId.trim() && opTokenSecret.trim()
              ? { opTokenId: opTokenId.trim(), opTokenSecret: opTokenSecret.trim() }
              : {}),
            ...(roTokenId.trim() && roTokenSecret.trim()
              ? { roTokenId: roTokenId.trim(), roTokenSecret: roTokenSecret.trim() }
              : {}),
            ...(pamPassword
              ? { pamUsername: pamUsername.trim() || 'root@pam', pamPassword }
              : {}),
            ...(sshUsername.trim() ? { sshUsername: sshUsername.trim() } : {}),
            ...(Number(sshPort) && Number(sshPort) !== 22 ? { sshPort: Number(sshPort) } : {}),
            ...(sshPrivateKey.trim() ? { sshPrivateKey: sshPrivateKey.trim() } : {}),
            verifySsl,
          }),
        });
        toast(`Cluster '${name}' added`, 'success');
      }
      setClusterModalOpen(false);
      await refreshClusters();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save cluster', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (cluster: Cluster) => {
    setTestingId(cluster.id);
    try {
      const res = await apiFetch<{
        ok: boolean;
        latencyMs: number;
        version: { version: string; release: string };
        opOk?: boolean;
        opError?: string;
        roOk?: boolean;
        roError?: string;
        pamOk?: boolean;
        pamError?: string;
        sshOk?: boolean;
        sshMode?: 'key';
        sshSensors?: number;
        sshHostKeyFingerprint?: string;
        sshError?: string;
      }>(`/api/clusters/${cluster.id}/test`, { method: 'POST' });
      const opMsg =
        res.opOk === true
          ? ' · Op token OK'
          : res.opOk === false
            ? ` · Op token FAILED (${res.opError || 'error'})`
            : '';
      const roMsg =
        res.roOk === true
          ? ' · RO token OK'
          : res.roOk === false
            ? ` · RO token FAILED (${res.roError || 'error'})`
            : '';
      const pamMsg =
        res.pamOk === true
          ? ' · PAM shell auth OK'
          : res.pamOk === false
            ? ` · PAM auth FAILED (${res.pamError || 'error'})`
            : '';
      const sshMsg =
        res.sshOk === true
          ? ` · SSH sensors OK (${res.sshSensors ?? 0} sensors)`
          : res.sshOk === false
            ? ` · SSH sensors FAILED (${res.sshError || 'error'})`
            : '';
      toast(
        `Connected to ${cluster.name}: PVE ${res.version.version}-${res.version.release} (${res.latencyMs}ms)${opMsg}${roMsg}${pamMsg}${sshMsg}`,
        res.opOk === false || res.roOk === false || res.pamOk === false || res.sshOk === false
          ? 'info'
          : 'success'
      );
      await refreshClusters();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Connection test failed', 'error');
    } finally {
      setTestingId(null);
    }
  };

  const handleResetHostKeys = async (cluster: Cluster) => {
    setResettingHostKeysId(cluster.id);
    try {
      const res = await apiFetch<{ ok: boolean; cleared: number }>(
        `/api/clusters/${cluster.id}/ssh-host-keys`,
        { method: 'DELETE' }
      );
      toast(`Cleared ${res.cleared} pinned SSH host key(s) for '${cluster.name}'`, 'success');
      await refreshClusters();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to clear SSH host keys', 'error');
    } finally {
      setResettingHostKeysId(null);
    }
  };

  const handleUnlinkOidc = async () => {
    setOidcLinkBusy(true);
    try {
      await apiFetch('/api/auth/oidc/unlink', { method: 'POST' });
      await refreshUser();
      toast('SSO identity unlinked from your account', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to unlink SSO account', 'error');
    } finally {
      setOidcLinkBusy(false);
    }
  };

  const handleDeleteCluster = async () => {
    if (!deleteTarget) return;
    setSaving(true);
    try {
      await apiFetch(`/api/clusters/${deleteTarget.id}`, { method: 'DELETE' });
      toast(`Removed cluster '${deleteTarget.name}'`, 'success');
      setDeleteTarget(null);
      await refreshClusters();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to delete cluster', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwSaving(true);
    try {
      await apiFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      toast('Your password has been updated', 'success');
      setCurrentPassword('');
      setNewPassword('');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to update password', 'error');
    } finally {
      setPwSaving(false);
    }
  };

  const handleStartTotpSetup = async () => {
    setTotpBusy(true);
    try {
      const res = await apiFetch<{ secret: string; otpauthUri: string }>('/api/auth/totp/setup', {
        method: 'POST',
      });
      const qrDataUrl = await QRCode.toDataURL(res.otpauthUri, {
        width: 200,
        margin: 1,
        color: { dark: '#111827', light: '#ffffff' },
      });
      setTotpSecret(res.secret);
      setTotpQrUrl(qrDataUrl);
      setTotpVerifyCode('');
      setRecoveryCodes(null);
      setTotpSetupOpen(true);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to start 2FA setup', 'error');
    } finally {
      setTotpBusy(false);
    }
  };

  const handleVerifyTotpSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setTotpBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; recoveryCodes: string[] }>('/api/auth/totp/verify', {
        method: 'POST',
        body: JSON.stringify({ code: totpVerifyCode }),
      });
      setRecoveryCodes(res.recoveryCodes);
      await refreshUser();
      toast('Two-factor authentication enabled', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Invalid verification code', 'error');
    } finally {
      setTotpBusy(false);
    }
  };

  const handleDisableTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    setTotpBusy(true);
    try {
      await apiFetch('/api/auth/totp/disable', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: totpDisablePassword, code: totpDisableCode }),
      });
      setTotpDisableOpen(false);
      setTotpDisablePassword('');
      setTotpDisableCode('');
      await refreshUser();
      toast('Two-factor authentication disabled', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to disable 2FA', 'error');
    } finally {
      setTotpBusy(false);
    }
  };

  const handleSaveOidc = async (e: React.FormEvent) => {
    e.preventDefault();
    setOidcSaving(true);
    try {
      const res = await apiFetch<{ oidc: OidcSettings }>('/api/settings/oidc', {
        method: 'PUT',
        body: JSON.stringify({
          enabled: oidc.enabled,
          providerName: oidc.providerName,
          issuerUrl: oidc.issuerUrl,
          clientId: oidc.clientId,
          ...(oidcSecretInput.trim() ? { clientSecret: oidcSecretInput.trim() } : {}),
          redirectUri: oidc.redirectUri,
          scopes: oidc.scopes,
          autoProvision: oidc.autoProvision,
          defaultRole: oidc.defaultRole,
          adminGroup: oidc.adminGroup,
          groupsClaim: oidc.groupsClaim,
        }),
      });
      setOidc(res.oidc);
      setOidcSecretInput('');
      toast('OIDC SSO settings saved', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save OIDC settings', 'error');
    } finally {
      setOidcSaving(false);
    }
  };

  const defaultCallbackUrl = `${window.location.origin}/api/auth/oidc/callback`;

  const postureWarnings: Array<{ id: string; level: 'warn' | 'info'; message: string }> = [];
  if (isAdmin) {
    if (!user?.totpEnabled) {
      postureWarnings.push({
        id: 'admin-2fa',
        level: 'warn',
        message: 'Two-factor authentication (2FA) is not enabled on your admin account.',
      });
    }
    for (const c of clusters) {
      if (!c.hasRoToken) {
        postureWarnings.push({
          id: `${c.id}-ro`,
          level: 'warn',
          message: `Cluster '${c.name}' has no Read-Only (PVEAuditor) token — viewer accounts are blocked (fail-closed) until one is configured.`,
        });
      }
      if (!c.hasOpToken) {
        postureWarnings.push({
          id: `${c.id}-op`,
          level: 'info',
          message: `Cluster '${c.name}' has no scoped Operator token — operator requests fall back to the primary token with Vex allow-list enforcement.`,
        });
      }
      if (!c.verifySsl) {
        postureWarnings.push({
          id: `${c.id}-tls`,
          level: 'info',
          message: `Cluster '${c.name}' has TLS certificate verification disabled.`,
        });
      }
      if (c.hasSshKey && (!c.sshHostKeys || c.sshHostKeys.length === 0)) {
        postureWarnings.push({
          id: `${c.id}-ssh-tofu`,
          level: 'info',
          message: `Cluster '${c.name}' has an SSH key configured with no pinned host key yet — click Test to pin the host fingerprint.`,
        });
      }
    }
  }

  return (
    <div className="space-y-6 max-w-5xl">
      <div>
        <h1 className="text-xl font-bold text-[var(--text-primary)]">Settings</h1>
        <p className="text-xs text-[var(--text-secondary)]">
          Manage Proxmox VE cluster connections, authentication security, SSO, and appearance
        </p>
      </div>

      {/* Security Posture Summary (Admin Only) */}
      {isAdmin && (
        <Card className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {postureWarnings.some((w) => w.level === 'warn') ? (
                <ShieldAlert className="h-4 w-4 text-amber-400" />
              ) : (
                <ShieldCheck className="h-4 w-4 text-emerald-400" />
              )}
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">Security Posture</h2>
            </div>
            <Badge
              tone={
                postureWarnings.length === 0
                  ? 'success'
                  : postureWarnings.some((w) => w.level === 'warn')
                    ? 'warning'
                    : 'info'
              }
            >
              {postureWarnings.length === 0
                ? 'Hardened'
                : `${postureWarnings.length} recommendation${postureWarnings.length === 1 ? '' : 's'}`}
            </Badge>
          </div>
          {postureWarnings.length === 0 ? (
            <p className="text-xs text-emerald-400">
              All clusters have per-role API tokens, TLS verification, and pinned SSH host keys configured, and 2FA is active.
            </p>
          ) : (
            <ul className="space-y-1.5">
              {postureWarnings.map((w) => (
                <li
                  key={w.id}
                  className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                    w.level === 'warn'
                      ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-app)] text-[var(--text-secondary)]'
                  }`}
                >
                  <AlertTriangle
                    className={`h-3.5 w-3.5 shrink-0 mt-0.5 ${
                      w.level === 'warn' ? 'text-amber-400' : 'text-[var(--text-muted)]'
                    }`}
                  />
                  <span>{w.message}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {/* Proxmox Clusters */}
      <Card className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Proxmox VE Connections
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              API tokens are encrypted at rest with AES-256-GCM (HKDF). Assign scoped{' '}
              <code className="font-mono-code">Operator</code> and{' '}
              <code className="font-mono-code">PVEAuditor</code> tokens so Proxmox enforces least privilege per role.
            </p>
          </div>
          {isAdmin && (
            <Button variant="primary" size="sm" onClick={openAddCluster}>
              <Plus className="h-3.5 w-3.5" /> Add Cluster
            </Button>
          )}
        </div>

        <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)]">
          {clusters.map((c) => (
            <div key={c.id} className="space-y-2 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="rounded-lg bg-[var(--bg-elevated)] p-2 text-[var(--accent)]">
                    <Server className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-[var(--text-primary)]">{c.name}</span>
                      {c.isDefault && <Badge tone="accent">Default</Badge>}
                      {c.hasOpToken && (
                        <Badge tone="info">
                          <ShieldCheck className="h-3 w-3" /> Operator Token
                        </Badge>
                      )}
                      {c.hasRoToken && (
                        <Badge tone="success">
                          <ShieldCheck className="h-3 w-3" /> Read-Only Token
                        </Badge>
                      )}
                      {c.hasPamAuth && (
                        <Badge tone="info">
                          <KeyRound className="h-3 w-3" /> Seamless Shell
                        </Badge>
                      )}
                      {c.hasSshKey && (
                        <Badge tone="neutral">
                          <Thermometer className="h-3 w-3" /> SSH Sensors
                        </Badge>
                      )}
                    </div>
                    {isAdmin && (
                      <div className="text-xs text-[var(--text-muted)] font-mono-code truncate">
                        {c.host}:{c.port} · {c.tokenId}
                        {c.opTokenId ? ` · OP: ${c.opTokenId}` : ''}
                        {c.roTokenId ? ` · RO: ${c.roTokenId}` : ''}
                      </div>
                    )}
                  </div>
                </div>

                {isAdmin && (
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      loading={testingId === c.id}
                      onClick={() => void handleTest(c)}
                    >
                      <Plug className="h-3.5 w-3.5" /> Test
                    </Button>
                    <Button size="sm" onClick={() => openEditCluster(c)}>
                      <Edit2 className="h-3.5 w-3.5" /> Edit
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => setDeleteTarget(c)}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                )}
              </div>

              {isAdmin && c.sshHostKeys && c.sshHostKeys.length > 0 && (
                <div className="ml-11 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2 text-[11px]">
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                      <Fingerprint className="h-3.5 w-3.5 text-emerald-400" />
                      Pinned SSH Host Keys ({c.sshHostKeys.length})
                    </div>
                    {c.sshHostKeys.map((hk) => (
                      <div
                        key={`${hk.host}:${hk.port}`}
                        className="font-mono-code text-[10px] text-[var(--text-muted)] truncate"
                      >
                        {hk.host}:{hk.port} ({hk.keyType || 'ssh'}) · {hk.fingerprint}
                      </div>
                    ))}
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={resettingHostKeysId === c.id}
                    onClick={() => void handleResetHostKeys(c)}
                  >
                    <RotateCcw className="h-3 w-3" /> Reset Keys
                  </Button>
                </div>
              )}
            </div>
          ))}
          {clusters.length === 0 && (
            <div className="p-6 text-center text-xs text-[var(--text-muted)]">
              No Proxmox clusters configured yet.
            </div>
          )}
        </div>
      </Card>

      {/* Appearance, Password & 2FA */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Two-Factor Authentication (2FA)
            </h2>
            <Badge tone={user?.totpEnabled ? 'success' : 'neutral'}>
              <Smartphone className="h-3 w-3" />
              {user?.totpEnabled ? 'Enabled' : 'Disabled'}
            </Badge>
          </div>
          <p className="text-xs text-[var(--text-secondary)]">
            Protect your Vex account with a TOTP authenticator app (Authy, 1Password, Bitwarden,
            Google Authenticator) and one-time recovery codes.
          </p>
          {user?.totpEnabled ? (
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                setTotpDisablePassword('');
                setTotpDisableCode('');
                setTotpDisableOpen(true);
              }}
            >
              Disable 2FA
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              loading={totpBusy}
              onClick={() => void handleStartTotpSetup()}
            >
              <Smartphone className="h-3.5 w-3.5" /> Enable 2FA
            </Button>
          )}

          {publicOidc.enabled && (
            <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                  Single Sign-On ({publicOidc.providerName})
                </h3>
                <Badge tone={user?.oidcLinked ? 'success' : 'neutral'}>
                  {user?.oidcLinked ? 'Linked' : 'Not linked'}
                </Badge>
              </div>
              <p className="text-[11px] text-[var(--text-secondary)]">
                Explicitly bind your {publicOidc.providerName} identity to this Vex account. Vex
                never auto-links accounts by email or username.
              </p>
              {user?.oidcLinked ? (
                <Button
                  size="sm"
                  variant="secondary"
                  loading={oidcLinkBusy}
                  onClick={() => void handleUnlinkOidc()}
                >
                  <Unlink className="h-3.5 w-3.5" /> Unlink SSO
                </Button>
              ) : (
                <a href="/api/auth/oidc/link">
                  <Button size="sm" variant="secondary" type="button">
                    <Link2 className="h-3.5 w-3.5" /> Link {publicOidc.providerName}
                  </Button>
                </a>
              )}
            </div>
          )}

          <div className="pt-3 border-t border-[var(--border-subtle)] space-y-3">
            <h3 className="text-xs font-semibold text-[var(--text-primary)]">Appearance</h3>
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
              <div>
                <div className="text-xs text-[var(--text-primary)]">Theme</div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  {theme === 'system'
                    ? `Following system preference (${resolvedTheme} mode)`
                    : `Currently using ${theme} mode`}
                </div>
              </div>
              <ThemeSegmentedControl />
            </div>
            <div className="pt-2 border-t border-[var(--border-subtle)] text-xs text-[var(--text-muted)] flex items-center gap-2">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" /> Vex v{APP_VERSION} · MIT License
            </div>
          </div>
        </Card>

        <Card className="space-y-3">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">Change Password</h2>
          <form onSubmit={handleChangePassword} className="space-y-3">
            <Input
              label="Current Password"
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
            />
            <Input
              label="New Password (min 8 chars)"
              type="password"
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              required
            />
            <Button type="submit" variant="primary" size="sm" loading={pwSaving}>
              Update Password
            </Button>
          </form>
        </Card>
      </div>

      {/* OIDC / SSO Settings (Admin Only) */}
      {isAdmin && (
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-[var(--accent)]" />
                OIDC / Single Sign-On (SSO)
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Connect Authentik, Authelia, Keycloak, Pocket ID, or any OpenID Connect provider
                using Authorization Code + PKCE.
              </p>
            </div>
            <Switch
              checked={oidc.enabled}
              onChange={(v) => setOidc((prev) => ({ ...prev, enabled: v }))}
              label="Enable OIDC Login"
            />
          </div>

          <form onSubmit={handleSaveOidc} className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Input
                label="Provider Display Name"
                placeholder="e.g. Authentik, Keycloak, Pocket ID"
                value={oidc.providerName}
                onChange={(e) => setOidc((prev) => ({ ...prev, providerName: e.target.value }))}
              />
              <Input
                label="Issuer URL"
                placeholder="https://sso.example.internal/application/o/vex"
                value={oidc.issuerUrl}
                onChange={(e) => setOidc((prev) => ({ ...prev, issuerUrl: e.target.value }))}
              />
              <Input
                label="Client ID"
                placeholder="vex-client-id"
                value={oidc.clientId}
                onChange={(e) => setOidc((prev) => ({ ...prev, clientId: e.target.value }))}
              />
              <Input
                label={
                  oidc.hasClientSecret
                    ? 'Client Secret (saved — leave blank to keep)'
                    : 'Client Secret (optional for public PKCE clients)'
                }
                type="password"
                placeholder={oidc.hasClientSecret ? '••••••••••••' : ''}
                value={oidcSecretInput}
                onChange={(e) => setOidcSecretInput(e.target.value)}
              />
              <Input
                label="Redirect URI Override (optional)"
                placeholder={defaultCallbackUrl}
                value={oidc.redirectUri}
                onChange={(e) => setOidc((prev) => ({ ...prev, redirectUri: e.target.value }))}
              />
              <Input
                label="Scopes"
                placeholder="openid profile email"
                value={oidc.scopes}
                onChange={(e) => setOidc((prev) => ({ ...prev, scopes: e.target.value }))}
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
              <Select
                label="Default Role (Auto-Provisioned)"
                value={oidc.defaultRole}
                onChange={(e) =>
                  setOidc((prev) => ({ ...prev, defaultRole: e.target.value as UserRole }))
                }
              >
                <option value="viewer">Viewer (Read-Only)</option>
                <option value="operator">Operator</option>
                <option value="admin">Admin</option>
              </Select>
              <Input
                label="Admin Group Name (optional)"
                placeholder="e.g. proxmox-admins"
                value={oidc.adminGroup}
                onChange={(e) => setOidc((prev) => ({ ...prev, adminGroup: e.target.value }))}
              />
              <Input
                label="Groups Claim"
                placeholder="groups"
                value={oidc.groupsClaim}
                onChange={(e) => setOidc((prev) => ({ ...prev, groupsClaim: e.target.value }))}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <Switch
                checked={oidc.autoProvision}
                onChange={(v) => setOidc((prev) => ({ ...prev, autoProvision: v }))}
                label="Auto-create Vex accounts on first OIDC login"
              />
              <Button type="submit" variant="primary" size="sm" loading={oidcSaving}>
                Save OIDC Settings
              </Button>
            </div>
          </form>
        </Card>
      )}

      {/* Add / Edit Cluster Modal */}
      <Modal
        open={clusterModalOpen}
        onClose={() => setClusterModalOpen(false)}
        title={editingCluster ? `Edit Cluster: ${editingCluster.name}` : 'Add Proxmox Cluster'}
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleSaveCluster} className="space-y-3">
          <Input
            label="Cluster Name"
            placeholder="e.g. Production"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <Input
                label="Host / IP"
                placeholder="192.0.2.10"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                required
              />
            </div>
            <Input
              label="Port"
              type="number"
              value={port}
              onChange={(e) => setPort(e.target.value)}
              required
            />
          </div>
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3 space-y-2.5">
            <div className="text-xs font-semibold text-[var(--text-primary)]">
              Primary API Token (Admin)
            </div>
            <Input
              label="API Token ID"
              placeholder="vex-admin@pve!admin"
              value={tokenId}
              onChange={(e) => setTokenId(e.target.value)}
              required
            />
            <Input
              label={
                editingCluster
                  ? 'API Token Secret (leave blank unless changing host/port/TLS)'
                  : 'API Token Secret'
              }
              type="password"
              value={tokenSecret}
              onChange={(e) => setTokenSecret(e.target.value)}
              required={!editingCluster}
            />
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-[var(--text-primary)]">
                Optional Operator API Token (Operator Isolation)
              </div>
              {editingCluster?.hasOpToken && (
                <Switch
                  checked={clearOpToken}
                  onChange={setClearOpToken}
                  label="Remove Op token"
                />
              )}
            </div>
            <p className="text-[11px] text-[var(--text-muted)]">
              When configured (e.g. a PVE user with a scoped <code className="font-mono-code">VexOperator</code>{' '}
              role), all <code className="font-mono-code">operator</code> requests use this token so
              Proxmox enforces least privilege.
            </p>
            {!clearOpToken && (
              <>
                <Input
                  label="Operator Token ID"
                  placeholder="vex-operator@pve!operator"
                  value={opTokenId}
                  onChange={(e) => setOpTokenId(e.target.value)}
                />
                <Input
                  label={
                    editingCluster?.hasOpToken
                      ? 'Operator Token Secret (leave blank to keep existing)'
                      : 'Operator Token Secret'
                  }
                  type="password"
                  value={opTokenSecret}
                  onChange={(e) => setOpTokenSecret(e.target.value)}
                />
              </>
            )}
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-[var(--text-primary)]">
                Read-Only API Token (Required for Viewers)
              </div>
              {editingCluster?.hasRoToken && (
                <Switch
                  checked={clearRoToken}
                  onChange={setClearRoToken}
                  label="Remove RO token"
                />
              )}
            </div>
            <p className="text-[11px] text-[var(--text-muted)]">
              Assign a PVE user with the <code className="font-mono-code">PVEAuditor</code> role.
              Viewer accounts fail closed unless a read-only token is configured.
            </p>
            {!clearRoToken && (
              <>
                <Input
                  label="Read-Only Token ID"
                  placeholder="vex-viewer@pve!viewer"
                  value={roTokenId}
                  onChange={(e) => setRoTokenId(e.target.value)}
                />
                <Input
                  label={
                    editingCluster?.hasRoToken
                      ? 'Read-Only Token Secret (leave blank to keep existing)'
                      : 'Read-Only Token Secret'
                  }
                  type="password"
                  value={roTokenSecret}
                  onChange={(e) => setRoTokenSecret(e.target.value)}
                />
              </>
            )}
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-[var(--text-primary)]">
                Optional Proxmox PAM Login (Seamless Node Shell &amp; Upgrades)
              </div>
              {editingCluster?.hasPamAuth && (
                <Switch
                  checked={clearPamAuth}
                  onChange={setClearPamAuth}
                  label="Remove PAM login"
                />
              )}
            </div>
            <p className="text-[11px] text-[var(--text-muted)]">
              Proxmox VE requires a <code className="font-mono-code">root@pam</code> ticket rather
              than an API token to run <code className="font-mono-code">pveupgrade</code> and
              passwordless node shells. Encrypted at rest (AES-256-GCM) and used only for admin
              node terminals.
            </p>
            {!clearPamAuth && (
              <div className="grid grid-cols-2 gap-2.5">
                <Input
                  label="PAM Username"
                  placeholder="root@pam"
                  value={pamUsername}
                  onChange={(e) => setPamUsername(e.target.value)}
                />
                <Input
                  label={
                    editingCluster?.hasPamAuth
                      ? 'PAM Password (leave blank to keep)'
                      : 'PAM Password'
                  }
                  type="password"
                  value={pamPassword}
                  onChange={(e) => setPamPassword(e.target.value)}
                />
              </div>
            )}
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-[var(--text-primary)]">
                Optional SSH Key (Node Temperature Sensors)
              </div>
              {editingCluster?.hasSshKey && (
                <Switch
                  checked={clearSshKey}
                  onChange={setClearSshKey}
                  label="Remove SSH key"
                />
              )}
            </div>
            <p className="text-[11px] text-[var(--text-muted)]">
              Reads CPU &amp; board thermal sensors from <code className="font-mono-code">/sys/class/hwmon</code>{' '}
              over key-only SSH with host-key pinning (TOFU). Use a dedicated non-root user (e.g.{' '}
              <code className="font-mono-code">vex-sensors</code>) restricted via forced command.
              PAM passwords are never sent over SSH.
            </p>
            {!clearSshKey && (
              <>
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="col-span-2">
                    <Input
                      label="SSH Username"
                      placeholder="vex-sensors"
                      value={sshUsername}
                      onChange={(e) => setSshUsername(e.target.value)}
                    />
                  </div>
                  <Input
                    label="SSH Port"
                    type="number"
                    value={sshPort}
                    onChange={(e) => setSshPort(e.target.value)}
                  />
                </div>
                <label className="block space-y-1.5">
                  <span className="block text-xs font-medium text-[var(--text-secondary)]">
                    {editingCluster?.hasSshKey
                      ? 'SSH Private Key (leave blank to keep existing)'
                      : 'SSH Private Key (optional, PEM / OpenSSH)'}
                  </span>
                  <textarea
                    rows={3}
                    placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                    value={sshPrivateKey}
                    onChange={(e) => setSshPrivateKey(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-mono-code text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] transition-colors"
                  />
                </label>
              </>
            )}
          </div>

          <Switch checked={verifySsl} onChange={setVerifySsl} label="Verify TLS certificate" />
          <div className="pt-2 flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setClusterModalOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" loading={saving}>
              {editingCluster ? 'Save Changes' : 'Save Cluster'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* TOTP 2FA Setup Modal */}
      <Modal
        open={totpSetupOpen}
        onClose={() => setTotpSetupOpen(false)}
        title={recoveryCodes ? 'Save Your Recovery Codes' : 'Set Up Two-Factor Authentication'}
      >
        {recoveryCodes ? (
          <div className="space-y-4">
            <p className="text-xs text-[var(--text-secondary)]">
              Store these one-time recovery codes in a password manager. Each code can be used once
              if you lose access to your authenticator app. They will not be shown again.
            </p>
            <div className="grid grid-cols-2 gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3 font-mono-code text-xs text-[var(--text-primary)]">
              {recoveryCodes.map((c) => (
                <div key={c} className="rounded bg-[var(--bg-elevated)] px-2.5 py-1.5 text-center">
                  {c}
                </div>
              ))}
            </div>
            <div className="flex justify-between gap-2">
              <Button
                size="sm"
                onClick={() => {
                  void navigator.clipboard.writeText(recoveryCodes.join('\n'));
                  toast('Recovery codes copied to clipboard', 'success');
                }}
              >
                <Copy className="h-3.5 w-3.5" /> Copy All
              </Button>
              <Button variant="primary" size="sm" onClick={() => setTotpSetupOpen(false)}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleVerifyTotpSetup} className="space-y-4">
            <p className="text-xs text-[var(--text-secondary)]">
              Scan this QR code with your authenticator app, or enter the secret key manually, then
              enter the 6-digit code below to activate 2FA.
            </p>
            {totpQrUrl && (
              <div className="flex justify-center">
                <img
                  src={totpQrUrl}
                  alt="TOTP QR Code"
                  className="h-44 w-44 rounded-xl border border-[var(--border-subtle)] bg-white p-2"
                />
              </div>
            )}
            <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2">
              <code className="text-xs font-mono-code text-[var(--text-primary)] break-all">
                {totpSecret}
              </code>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(totpSecret);
                  toast('Secret key copied', 'success');
                }}
                className="shrink-0 rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                title="Copy secret"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
            </div>
            <Input
              label="6-Digit Verification Code"
              placeholder="123456"
              value={totpVerifyCode}
              onChange={(e) => setTotpVerifyCode(e.target.value)}
              autoComplete="one-time-code"
              required
            />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" type="button" onClick={() => setTotpSetupOpen(false)}>
                Cancel
              </Button>
              <Button variant="primary" type="submit" loading={totpBusy}>
                Verify & Enable 2FA
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Disable 2FA Modal */}
      <Modal
        open={totpDisableOpen}
        onClose={() => setTotpDisableOpen(false)}
        title="Disable Two-Factor Authentication"
      >
        <form onSubmit={handleDisableTotp} className="space-y-3">
          <p className="text-xs text-[var(--text-secondary)]">
            Enter your current password and a valid 6-digit authenticator (or recovery) code to
            confirm disabling two-factor authentication.
          </p>
          <Input
            label="Current Password"
            type="password"
            value={totpDisablePassword}
            onChange={(e) => setTotpDisablePassword(e.target.value)}
            required
          />
          <Input
            label="2FA or Recovery Code"
            placeholder="123456 or XXXX-XXXX"
            value={totpDisableCode}
            onChange={(e) => setTotpDisableCode(e.target.value)}
            autoComplete="one-time-code"
            required
          />
          <div className="pt-2 flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setTotpDisableOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" type="submit" loading={totpBusy}>
              Disable 2FA
            </Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleDeleteCluster()}
        title="Remove Cluster"
        message={`Remove '${deleteTarget?.name}' from Vex?`}
        confirmLabel="Remove"
        loading={saving}
      />
    </div>
  );
}
