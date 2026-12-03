import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Shield, Trash2, KeyRound, Edit2, Smartphone } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatDateTime } from '../lib/format';
import type { AuditLog, UserRole, VexUser } from '../types';
import { useAuth } from '../contexts/AuthContext';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Input,
  Modal,
  Select,
  Switch,
  Tabs,
  useToast,
} from '../components/ui';

export function UsersPage() {
  const { user: currentUser } = useAuth();
  const { toast } = useToast();
  const [tab, setTab] = useState<'users' | 'audit'>('users');
  const [users, setUsers] = useState<VexUser[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);

  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<VexUser | null>(null);
  const [resetTarget, setResetTarget] = useState<VexUser | null>(null);
  const [reset2faTarget, setReset2faTarget] = useState<VexUser | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<VexUser | null>(null);

  const [formUsername, setFormUsername] = useState('');
  const [formDisplayName, setFormDisplayName] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formPassword, setFormPassword] = useState('');
  const [formRole, setFormRole] = useState<UserRole>('operator');
  const [formEnabled, setFormEnabled] = useState(true);
  const [saving, setSaving] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [uRes, aRes] = await Promise.all([
        apiFetch<{ users: VexUser[] }>('/api/users'),
        apiFetch<{ logs: AuditLog[] }>('/api/audit?limit=150'),
      ]);
      setUsers(uRes.users);
      setLogs(aRes.logs);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to load users', 'error');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiFetch('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          username: formUsername,
          displayName: formDisplayName,
          email: formEmail,
          password: formPassword,
          role: formRole,
        }),
      });
      toast(`User ${formUsername} created`, 'success');
      setCreateOpen(false);
      setFormUsername('');
      setFormDisplayName('');
      setFormEmail('');
      setFormPassword('');
      await loadData();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to create user', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setSaving(true);
    try {
      await apiFetch(`/api/users/${editTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          displayName: formDisplayName,
          email: formEmail,
          role: formRole,
          enabled: formEnabled,
        }),
      });
      toast(`Updated ${editTarget.username}`, 'success');
      setEditTarget(null);
      await loadData();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to update user', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    setSaving(true);
    try {
      await apiFetch(`/api/users/${resetTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ password: formPassword }),
      });
      toast(`Password reset for ${resetTarget.username}`, 'success');
      setResetTarget(null);
      setFormPassword('');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to reset password', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setSaving(true);
    try {
      await apiFetch(`/api/users/${deleteTarget.id}`, { method: 'DELETE' });
      toast(`Deleted ${deleteTarget.username}`, 'success');
      setDeleteTarget(null);
      await loadData();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to delete user', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleReset2fa = async () => {
    if (!reset2faTarget) return;
    setSaving(true);
    try {
      await apiFetch(`/api/users/${reset2faTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ resetTotp: true }),
      });
      toast(`2FA reset for ${reset2faTarget.username}`, 'success');
      setReset2faTarget(null);
      await loadData();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to reset 2FA', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5 max-w-6xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[var(--text-primary)]">Users & Access Control</h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Manage Vex accounts, roles (admin, operator, viewer), and security audit trail
          </p>
        </div>
        <Button
          variant="primary"
          onClick={() => {
            setFormUsername('');
            setFormDisplayName('');
            setFormEmail('');
            setFormPassword('');
            setFormRole('operator');
            setCreateOpen(true);
          }}
        >
          <Plus className="h-4 w-4" /> Add User
        </Button>
      </div>

      <Tabs
        active={tab}
        onChange={(id) => setTab(id as 'users' | 'audit')}
        tabs={[
          { id: 'users', label: 'Local Users', badge: users.length },
          { id: 'audit', label: 'Audit Log', badge: logs.length },
        ]}
      />

      {tab === 'users' ? (
        <Card padding="p-0" className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-4 py-3 font-medium">User</th>
                  <th className="px-4 py-3 font-medium">Role</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Last Login</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {users.map((u) => (
                  <tr key={u.id} className="hover:bg-[var(--bg-hover)]/50">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-[var(--text-primary)]">{u.username}</div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        {u.displayName || '—'} {u.email ? `· ${u.email}` : ''}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <Badge
                        tone={
                          u.role === 'admin' ? 'accent' : u.role === 'operator' ? 'info' : 'neutral'
                        }
                      >
                        <Shield className="h-3 w-3" /> {u.role}
                      </Badge>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        <Badge tone={u.enabled ? 'success' : 'danger'}>
                          {u.enabled ? 'Active' : 'Disabled'}
                        </Badge>
                        {u.totpEnabled && (
                          <Badge tone="info">
                            <Smartphone className="h-3 w-3" /> 2FA
                          </Badge>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-[var(--text-secondary)]">
                      {formatDateTime(u.lastLoginAt)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          size="sm"
                          onClick={() => {
                            setEditTarget(u);
                            setFormDisplayName(u.displayName);
                            setFormEmail(u.email);
                            setFormRole(u.role);
                            setFormEnabled(u.enabled);
                          }}
                        >
                          <Edit2 className="h-3.5 w-3.5" /> Edit
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => {
                            setResetTarget(u);
                            setFormPassword('');
                          }}
                        >
                          <KeyRound className="h-3.5 w-3.5" /> Password
                        </Button>
                        {u.totpEnabled && (
                          <Button size="sm" onClick={() => setReset2faTarget(u)}>
                            <Smartphone className="h-3.5 w-3.5" /> Reset 2FA
                          </Button>
                        )}
                        {u.id !== currentUser?.id && (
                          <Button size="sm" variant="danger" onClick={() => setDeleteTarget(u)}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
                {!loading && users.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-[var(--text-muted)]">
                      No users found
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
      ) : (
        <Card padding="p-0" className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-4 py-3 font-medium">Time</th>
                  <th className="px-4 py-3 font-medium">User</th>
                  <th className="px-4 py-3 font-medium">Action</th>
                  <th className="px-4 py-3 font-medium">Target</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {logs.map((l) => (
                  <tr key={l.id} className="hover:bg-[var(--bg-hover)]/40">
                    <td className="px-4 py-2.5 text-[var(--text-muted)]">
                      {formatDateTime(l.created_at)}
                    </td>
                    <td className="px-4 py-2.5 font-medium text-[var(--text-primary)]">
                      {l.username || 'system'}
                    </td>
                    <td className="px-4 py-2.5 font-mono-code text-[var(--text-secondary)]">
                      {l.action}
                    </td>
                    <td className="px-4 py-2.5 font-mono-code text-[var(--text-secondary)]">
                      {l.target}
                    </td>
                    <td className="px-4 py-2.5">
                      <Badge tone={l.status < 400 ? 'success' : 'danger'}>{l.status}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Create Vex User">
        <form onSubmit={handleCreate} className="space-y-3">
          <Input
            label="Username"
            value={formUsername}
            onChange={(e) => setFormUsername(e.target.value)}
            required
          />
          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Display Name"
              value={formDisplayName}
              onChange={(e) => setFormDisplayName(e.target.value)}
            />
            <Input
              label="Email"
              type="email"
              value={formEmail}
              onChange={(e) => setFormEmail(e.target.value)}
            />
          </div>
          <Input
            label="Initial Password (min 8 chars)"
            type="password"
            minLength={8}
            value={formPassword}
            onChange={(e) => setFormPassword(e.target.value)}
            required
          />
          <Select
            label="Role"
            value={formRole}
            onChange={(e) => setFormRole(e.target.value as UserRole)}
          >
            <option value="admin">Admin — Full Proxmox & Vex control</option>
            <option value="operator">Operator — Power, consoles, snapshots, backups</option>
            <option value="viewer">Viewer — Read-only monitoring</option>
          </Select>
          <div className="pt-2 flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" loading={saving}>
              Create User
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        title={`Edit User: ${editTarget?.username}`}
      >
        <form onSubmit={handleEdit} className="space-y-3">
          <Input
            label="Display Name"
            value={formDisplayName}
            onChange={(e) => setFormDisplayName(e.target.value)}
          />
          <Input
            label="Email"
            type="email"
            value={formEmail}
            onChange={(e) => setFormEmail(e.target.value)}
          />
          <Select
            label="Role"
            value={formRole}
            onChange={(e) => setFormRole(e.target.value as UserRole)}
          >
            <option value="admin">Admin</option>
            <option value="operator">Operator</option>
            <option value="viewer">Viewer</option>
          </Select>
          <Switch checked={formEnabled} onChange={setFormEnabled} label="Account enabled" />
          <div className="pt-2 flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setEditTarget(null)}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" loading={saving}>
              Save Changes
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(resetTarget)}
        onClose={() => setResetTarget(null)}
        title={`Reset Password: ${resetTarget?.username}`}
      >
        <form onSubmit={handleResetPassword} className="space-y-3">
          <Input
            label="New Password (min 8 chars)"
            type="password"
            minLength={8}
            value={formPassword}
            onChange={(e) => setFormPassword(e.target.value)}
            required
          />
          <div className="pt-2 flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setResetTarget(null)}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" loading={saving}>
              Reset Password
            </Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(reset2faTarget)}
        onClose={() => setReset2faTarget(null)}
        onConfirm={() => void handleReset2fa()}
        title="Reset Two-Factor Authentication"
        message={`Disable 2FA and revoke active sessions for '${reset2faTarget?.username}'?`}
        confirmLabel="Reset 2FA"
        loading={saving}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleDelete()}
        title="Delete User"
        message={`Are you sure you want to delete user '${deleteTarget?.username}'?`}
        confirmLabel="Delete"
        loading={saving}
      />
    </div>
  );
}
