import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Copy,
  HardDrive,
  KeyRound,
  Plus,
  Server,
  Shield,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { useCluster } from '../contexts/ClusterContext';
import { useAuth } from '../contexts/AuthContext';
import { useTaskTracker } from '../contexts/TaskTrackerContext';
import { pveGet, pveMutate } from '../lib/api';
import { formatBytes, formatPct, formatUptime } from '../lib/format';
import { FirewallPanel } from '../components/firewall/FirewallPanel';
import { WorkloadsTable } from '../components/workloads/WorkloadsTable';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  GaugeRing,
  Input,
  Modal,
  Select,
  StatusDot,
  Switch,
  Tabs,
  useToast,
} from '../components/ui';
import type { PveResource } from '../types';

export function DashboardPage() {
  const { activeCluster, resources, tasks, refreshResources } = useCluster();
  const { user } = useAuth();
  const { openTaskLog } = useTaskTracker();
  const { toast } = useToast();
  const navigate = useNavigate();

  const isAdmin = user?.role === 'admin';

  const [tab, setTab] = useState('overview');

  // Sub-tab data
  const [clusterStatus, setClusterStatus] = useState<Array<Record<string, unknown>>>([]);
  const [storagesCfg, setStoragesCfg] = useState<Array<Record<string, unknown>>>([]);
  const [backups, setBackups] = useState<Array<Record<string, unknown>>>([]);
  const [pveUsers, setPveUsers] = useState<Array<Record<string, unknown>>>([]);
  const [pveRoles, setPveRoles] = useState<Array<Record<string, unknown>>>([]);
  const [pveAcl, setPveAcl] = useState<Array<Record<string, unknown>>>([]);
  const [haResources, setHaResources] = useState<Array<Record<string, unknown>>>([]);
  const [dcOptions, setDcOptions] = useState<Record<string, unknown>>({});

  // Backup job modal
  const [backupModalOpen, setBackupModalOpen] = useState(false);
  const [bkStorage, setBkStorage] = useState('local');
  const [bkSchedule, setBkSchedule] = useState('0 2 * * *');
  const [bkMode, setBkMode] = useState('snapshot');
  const [bkAll, setBkAll] = useState(true);

  // Storage CRUD modal
  const [addStorageOpen, setAddStorageOpen] = useState(false);
  const [stId, setStId] = useState('');
  const [stType, setStType] = useState<'dir' | 'nfs' | 'cifs' | 'pbs'>('nfs');
  const [stContent, setStContent] = useState('images,rootdir,iso,vztmpl,backup');
  const [stPath, setStPath] = useState('/mnt/storage');
  const [stServer, setStServer] = useState('');
  const [stExport, setStExport] = useState('/export');
  const [stShare, setStShare] = useState('');
  const [stUser, setStUser] = useState('');
  const [stPass, setStPass] = useState('');
  const [stDatastore, setStDatastore] = useState('');
  const [stFingerprint, setStFingerprint] = useState('');
  const [deleteStorageTarget, setDeleteStorageTarget] = useState<string | null>(null);
  const [storageSaving, setStorageSaving] = useState(false);

  // PVE Permissions CRUD modals
  const [addPveUserOpen, setAddPveUserOpen] = useState(false);
  const [pveUserId, setPveUserId] = useState('');
  const [pveUserPassword, setPveUserPassword] = useState('');
  const [pveUserEmail, setPveUserEmail] = useState('');
  const [pveUserComment, setPveUserComment] = useState('');

  const [addTokenOpen, setAddTokenOpen] = useState(false);
  const [tokUserId, setTokUserId] = useState('');
  const [tokName, setTokName] = useState('');
  const [tokPrivsep, setTokPrivsep] = useState(true);
  const [tokComment, setTokComment] = useState('');
  const [createdToken, setCreatedToken] = useState<{ fullId: string; value: string } | null>(null);

  const [addAclOpen, setAddAclOpen] = useState(false);
  const [aclPath, setAclPath] = useState('/');
  const [aclUser, setAclUser] = useState('');
  const [aclRole, setAclRole] = useState('PVEAuditor');
  const [aclPropagate, setAclPropagate] = useState(true);
  const [permBusy, setPermBusy] = useState(false);

  const nodes = useMemo(() => resources.filter((r) => r.type === 'node'), [resources]);
  const guests = useMemo(
    () =>
      resources
        .filter((r) => r.type === 'qemu' || r.type === 'lxc')
        .sort((a, b) => (a.vmid ?? 0) - (b.vmid ?? 0)),
    [resources]
  );

  const stats = useMemo(() => {
    const totalCpu = nodes.reduce((acc, n) => acc + (n.maxcpu ?? 0), 0);
    const usedCpuWeighted = nodes.reduce((acc, n) => acc + (n.cpu ?? 0) * (n.maxcpu ?? 0), 0);
    const totalMem = nodes.reduce((acc, n) => acc + (n.maxmem ?? 0), 0);
    const usedMem = nodes.reduce((acc, n) => acc + (n.mem ?? 0), 0);
    const totalDisk = nodes.reduce((acc, n) => acc + (n.maxdisk ?? 0), 0);
    const usedDisk = nodes.reduce((acc, n) => acc + (n.disk ?? 0), 0);
    const runningGuests = guests.filter((g) => g.status === 'running').length;
    return {
      cpuPct: totalCpu > 0 ? (usedCpuWeighted / totalCpu) * 100 : 0,
      totalCpu,
      memPct: totalMem > 0 ? (usedMem / totalMem) * 100 : 0,
      usedMem,
      totalMem,
      diskPct: totalDisk > 0 ? (usedDisk / totalDisk) * 100 : 0,
      usedDisk,
      totalDisk,
      runningGuests,
      totalGuests: guests.length,
    };
  }, [nodes, guests]);

  // Health & alerts computation
  const healthAlerts = useMemo(() => {
    const alerts: Array<{
      id: string;
      severity: 'danger' | 'warning';
      message: string;
      task?: { node: string; upid: string };
    }> = [];

    for (const n of nodes) {
      if (n.status && n.status !== 'online') {
        alerts.push({
          id: `offline-${n.node}`,
          severity: 'danger',
          message: `Node ${n.node} is ${n.status}`,
        });
      }
      const cpuPct = (n.cpu ?? 0) * 100;
      if (cpuPct > 85) {
        alerts.push({
          id: `cpu-${n.node}`,
          severity: 'warning',
          message: `Node ${n.node} CPU usage at ${cpuPct.toFixed(0)}%`,
        });
      }
      const memPct = n.maxmem ? ((n.mem ?? 0) / n.maxmem) * 100 : 0;
      if (memPct > 85) {
        alerts.push({
          id: `mem-${n.node}`,
          severity: 'warning',
          message: `Node ${n.node} memory usage at ${memPct.toFixed(0)}%`,
        });
      }
      const diskPct = n.maxdisk ? ((n.disk ?? 0) / n.maxdisk) * 100 : 0;
      if (diskPct > 85) {
        alerts.push({
          id: `disk-${n.node}`,
          severity: 'warning',
          message: `Node ${n.node} root storage at ${diskPct.toFixed(0)}%`,
        });
      }
    }

    const failedTasks = tasks
      .filter((t) => Boolean(t.endtime) && Boolean(t.status) && t.status !== 'OK')
      .slice(0, 3);
    for (const ft of failedTasks) {
      alerts.push({
        id: `task-${ft.upid}`,
        severity: 'danger',
        message: `Task '${ft.type}' on ${ft.node} failed: ${ft.status}`,
        task: { node: ft.node, upid: ft.upid },
      });
    }

    return alerts;
  }, [nodes, tasks]);

  const backupStorages = useMemo(() => {
    const names = new Set<string>();
    for (const r of resources) {
      if (
        r.type === 'storage' &&
        r.storage &&
        (r.content || '')
          .split(',')
          .map((c) => c.trim())
          .includes('backup')
      ) {
        names.add(r.storage);
      }
    }
    return Array.from(names).sort();
  }, [resources]);

  // Deduplicated storage list for non-admin fallback
  const fallbackStorages = useMemo(() => {
    const map = new Map<string, PveResource>();
    for (const r of resources) {
      if (r.type === 'storage' && r.storage && !map.has(r.storage)) {
        map.set(r.storage, r);
      }
    }
    return Array.from(map.values());
  }, [resources]);

  useEffect(() => {
    if (backupModalOpen && backupStorages.length > 0 && !backupStorages.includes(bkStorage)) {
      setBkStorage(backupStorages[0]);
    }
  }, [backupModalOpen, backupStorages, bkStorage]);

  const loadTabData = useCallback(
    async (targetTab: string = tab) => {
      if (!activeCluster) return;
      if (targetTab === 'cluster') {
        try {
          const d = await pveGet<Array<Record<string, unknown>>>(activeCluster.id, '/cluster/status');
          setClusterStatus(Array.isArray(d) ? d : []);
        } catch {
          // ignore
        }
      } else if (targetTab === 'storage') {
        if (!isAdmin) return;
        try {
          const d = await pveGet<Array<Record<string, unknown>>>(activeCluster.id, '/storage');
          setStoragesCfg(Array.isArray(d) ? d : []);
        } catch {
          // ignore
        }
      } else if (targetTab === 'backups') {
        try {
          const d = await pveGet<Array<Record<string, unknown>>>(activeCluster.id, '/cluster/backup');
          setBackups(Array.isArray(d) ? d : []);
        } catch {
          // ignore
        }
      } else if (targetTab === 'permissions') {
        if (!isAdmin) return;
        const [u, r, a] = await Promise.all([
          pveGet<Array<Record<string, unknown>>>(activeCluster.id, '/access/users').catch(() => []),
          pveGet<Array<Record<string, unknown>>>(activeCluster.id, '/access/roles').catch(() => []),
          pveGet<Array<Record<string, unknown>>>(activeCluster.id, '/access/acl').catch(() => []),
        ]);
        setPveUsers(Array.isArray(u) ? u : []);
        setPveRoles(Array.isArray(r) ? r : []);
        setPveAcl(Array.isArray(a) ? a : []);
      } else if (targetTab === 'ha') {
        try {
          const d = await pveGet<Array<Record<string, unknown>>>(activeCluster.id, '/cluster/ha/resources');
          setHaResources(Array.isArray(d) ? d : []);
        } catch {
          setHaResources([]);
        }
      } else if (targetTab === 'options') {
        try {
          const d = await pveGet<Record<string, unknown>>(activeCluster.id, '/cluster/options');
          setDcOptions(d || {});
        } catch {
          setDcOptions({});
        }
      }
    },
    [activeCluster, tab, isAdmin]
  );

  useEffect(() => {
    void loadTabData();
  }, [loadTabData]);

  if (!activeCluster) {
    return (
      <EmptyState
        icon={<Server className="h-6 w-6" />}
        title="No Proxmox Cluster Connected"
        description="Add a Proxmox VE host or cluster in Settings to start managing your infrastructure."
        action={
          <Button variant="primary" onClick={() => navigate('/settings')}>
            Configure Cluster
          </Button>
        }
      />
    );
  }

  const handleAddStorage = async (e: React.FormEvent) => {
    e.preventDefault();
    setStorageSaving(true);
    try {
      const payload: Record<string, unknown> = {
        storage: stId.trim(),
        type: stType,
        content: stContent.trim(),
      };
      if (stType === 'dir') {
        payload.path = stPath.trim();
      } else if (stType === 'nfs') {
        payload.server = stServer.trim();
        payload.export = stExport.trim();
      } else if (stType === 'cifs') {
        payload.server = stServer.trim();
        payload.share = stShare.trim();
        if (stUser.trim()) payload.username = stUser.trim();
        if (stPass) payload.password = stPass;
      } else if (stType === 'pbs') {
        payload.server = stServer.trim();
        payload.datastore = stDatastore.trim();
        if (stUser.trim()) payload.username = stUser.trim();
        if (stPass) payload.password = stPass;
        if (stFingerprint.trim()) payload.fingerprint = stFingerprint.trim();
      }
      await pveMutate(activeCluster.id, 'POST', '/storage', payload);
      toast(`Storage '${stId}' added`, 'success');
      setAddStorageOpen(false);
      setStId('');
      setStPass('');
      void loadTabData('storage');
      void refreshResources();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to add storage', 'error');
    } finally {
      setStorageSaving(false);
    }
  };

  const handleDeleteStorage = async () => {
    if (!deleteStorageTarget) return;
    setStorageSaving(true);
    try {
      await pveMutate(
        activeCluster.id,
        'DELETE',
        `/storage/${encodeURIComponent(deleteStorageTarget)}`
      );
      toast(`Storage '${deleteStorageTarget}' deleted`, 'success');
      setDeleteStorageTarget(null);
      void loadTabData('storage');
      void refreshResources();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to delete storage', 'error');
    } finally {
      setStorageSaving(false);
    }
  };

  const handleAddPveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setPermBusy(true);
    try {
      await pveMutate(activeCluster.id, 'POST', '/access/users', {
        userid: pveUserId.trim(),
        ...(pveUserPassword ? { password: pveUserPassword } : {}),
        ...(pveUserEmail.trim() ? { email: pveUserEmail.trim() } : {}),
        ...(pveUserComment.trim() ? { comment: pveUserComment.trim() } : {}),
        enable: 1,
      });
      toast(`PVE user '${pveUserId}' created`, 'success');
      setAddPveUserOpen(false);
      setPveUserId('');
      setPveUserPassword('');
      setPveUserEmail('');
      setPveUserComment('');
      void loadTabData('permissions');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to create PVE user', 'error');
    } finally {
      setPermBusy(false);
    }
  };

  const handleCreatePveToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setPermBusy(true);
    try {
      const res = await pveMutate<{ 'full-tokenid'?: string; value?: string }>(
        activeCluster.id,
        'POST',
        `/access/users/${encodeURIComponent(tokUserId)}/token/${encodeURIComponent(tokName.trim())}`,
        {
          privsep: tokPrivsep ? 1 : 0,
          ...(tokComment.trim() ? { comment: tokComment.trim() } : {}),
        }
      );
      setCreatedToken({
        fullId: res?.['full-tokenid'] || `${tokUserId}!${tokName.trim()}`,
        value: res?.value || '',
      });
      toast('Proxmox API token generated', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to create API token', 'error');
    } finally {
      setPermBusy(false);
    }
  };

  const handleAddAcl = async (e: React.FormEvent) => {
    e.preventDefault();
    setPermBusy(true);
    try {
      await pveMutate(activeCluster.id, 'PUT', '/access/acl', {
        path: aclPath.trim() || '/',
        users: aclUser.trim(),
        roles: aclRole,
        propagate: aclPropagate ? 1 : 0,
      });
      toast('ACL entry added', 'success');
      setAddAclOpen(false);
      void loadTabData('permissions');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to add ACL', 'error');
    } finally {
      setPermBusy(false);
    }
  };

  const handleDeleteAcl = async (acl: Record<string, unknown>) => {
    try {
      const isGroup = acl.type === 'group';
      const isToken = acl.type === 'token';
      await pveMutate(activeCluster.id, 'PUT', '/access/acl', {
        path: String(acl.path),
        roles: String(acl.roleid),
        ...(isGroup
          ? { groups: String(acl.ugid) }
          : isToken
            ? { tokens: String(acl.ugid) }
            : { users: String(acl.ugid) }),
        delete: 1,
      });
      toast('ACL entry removed', 'success');
      void loadTabData('permissions');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to delete ACL', 'error');
    }
  };

  const dashboardTabs = [
    { id: 'overview', label: 'Overview' },
    { id: 'cluster', label: 'Cluster' },
    { id: 'storage', label: 'Storage' },
    { id: 'backups', label: 'Backup Jobs' },
    { id: 'firewall', label: 'Firewall' },
    ...(isAdmin ? [{ id: 'permissions', label: 'PVE Permissions' }] : []),
    { id: 'ha', label: 'HA' },
    { id: 'options', label: 'Options' },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[var(--text-primary)]">
            Datacenter · {activeCluster.name}
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            {nodes.length} node{nodes.length === 1 ? '' : 's'} · {stats.runningGuests}/{stats.totalGuests} workloads running
          </p>
        </div>
      </div>

      <Tabs active={tab} onChange={setTab} tabs={dashboardTabs} />

      {tab === 'overview' && (
        <div className="space-y-5">
          {/* Health & Alerts Bar */}
          {healthAlerts.length > 0 && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                Cluster Health Alerts ({healthAlerts.length})
              </div>
              <div className="flex flex-wrap gap-2">
                {healthAlerts.map((a) => (
                  <div
                    key={a.id}
                    className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1 text-xs ${
                      a.severity === 'danger'
                        ? 'border-red-500/30 bg-red-500/15 text-red-300'
                        : 'border-amber-500/30 bg-amber-500/15 text-amber-200'
                    }`}
                  >
                    <span>{a.message}</span>
                    {a.task && (
                      <button
                        type="button"
                        onClick={() => openTaskLog(a.task!.node, a.task!.upid)}
                        className="underline font-medium hover:text-white cursor-pointer"
                      >
                        Log
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <Card>
              <GaugeRing
                value={stats.cpuPct}
                label="Cluster CPU"
                sublabel={`${stats.totalCpu} vCPU cores`}
              />
            </Card>
            <Card>
              <GaugeRing
                value={stats.memPct}
                label="Memory Allocated"
                sublabel={`${formatBytes(stats.usedMem)} / ${formatBytes(stats.totalMem)}`}
              />
            </Card>
            <Card>
              <GaugeRing
                value={stats.diskPct}
                label="Root Storage"
                sublabel={`${formatBytes(stats.usedDisk)} / ${formatBytes(stats.totalDisk)}`}
              />
            </Card>
            <Card className="flex flex-col justify-center">
              <div className="text-xs font-medium text-[var(--text-secondary)]">Active Workloads</div>
              <div className="mt-1 text-2xl font-bold text-[var(--text-primary)]">
                {stats.runningGuests}{' '}
                <span className="text-sm font-normal text-[var(--text-muted)]">
                  / {stats.totalGuests} guests
                </span>
              </div>
              <div className="mt-1 text-xs text-emerald-400">
                {nodes.filter((n) => n.status === 'online').length} of {nodes.length} nodes online
              </div>
            </Card>
          </div>

          {/* Nodes strip */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {nodes.map((n) => (
              <Link
                key={n.id}
                to={`/nodes/${encodeURIComponent(n.node!)}`}
                className="block rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 hover:border-[var(--accent)] transition-colors"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <Server className="h-4 w-4 text-sky-400" />
                    <span className="font-semibold text-sm text-[var(--text-primary)]">{n.node}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusDot status={n.status} />
                    <span className="text-xs capitalize text-[var(--text-secondary)]">{n.status}</span>
                  </div>
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                  <div>
                    <div className="text-[var(--text-muted)]">CPU</div>
                    <div className="font-semibold text-[var(--text-primary)]">{formatPct(n.cpu)}</div>
                  </div>
                  <div>
                    <div className="text-[var(--text-muted)]">Memory</div>
                    <div className="font-semibold text-[var(--text-primary)]">
                      {formatBytes(n.mem)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--text-muted)]">Uptime</div>
                    <div className="font-semibold text-[var(--text-primary)]">
                      {formatUptime(n.uptime)}
                    </div>
                  </div>
                </div>
              </Link>
            ))}
          </div>

          {/* Workloads table */}
          <WorkloadsTable
            guests={guests}
            title="All VMs & Containers"
            showNodeColumn
            scopeKey={activeCluster.id}
          />
        </div>
      )}

      {tab === 'cluster' && (
        <Card padding="p-0" className="overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
              <tr>
                <th className="px-4 py-3 font-medium">Name</th>
                <th className="px-4 py-3 font-medium">Type</th>
                <th className="px-4 py-3 font-medium">IP</th>
                <th className="px-4 py-3 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {clusterStatus.map((row, i) => (
                <tr key={i}>
                  <td className="px-4 py-3 font-semibold text-[var(--text-primary)]">{String(row.name || '—')}</td>
                  <td className="px-4 py-3 text-[var(--text-secondary)]">{String(row.type || '—')}</td>
                  <td className="px-4 py-3 font-mono-code text-[var(--text-secondary)]">{String(row.ip || '—')}</td>
                  <td className="px-4 py-3">
                    <Badge tone={row.online === 1 || row.quorate === 1 ? 'success' : 'neutral'}>
                      {row.online === 1 ? 'Online' : row.quorate === 1 ? 'Quorate' : 'Configured'}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {tab === 'storage' && (
        <div className="space-y-3">
          {isAdmin && (
            <div className="flex justify-end">
              <Button variant="primary" size="sm" onClick={() => setAddStorageOpen(true)}>
                <Plus className="h-3.5 w-3.5" /> Add Storage
              </Button>
            </div>
          )}
          <Card padding="p-0" className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-3 font-medium">ID</th>
                    <th className="px-4 py-3 font-medium">Type</th>
                    <th className="px-4 py-3 font-medium">Content</th>
                    <th className="px-4 py-3 font-medium">Shared</th>
                    {isAdmin && <th className="px-4 py-3 font-medium text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {(isAdmin ? storagesCfg : fallbackStorages).map((s) => {
                    const storageName = String(s.storage);
                    const pluginType = String(
                      (s as Record<string, unknown>).type === 'storage'
                        ? (s as PveResource).plugintype || '—'
                        : (s as Record<string, unknown>).type || '—'
                    );
                    return (
                      <tr key={storageName}>
                        <td className="px-4 py-3 font-semibold text-[var(--text-primary)] flex items-center gap-2">
                          <HardDrive className="h-3.5 w-3.5 text-purple-400" />
                          {storageName}
                        </td>
                        <td className="px-4 py-3 text-[var(--text-secondary)]">{pluginType}</td>
                        <td className="px-4 py-3 font-mono-code text-[var(--text-secondary)]">
                          {String(s.content || '—')}
                        </td>
                        <td className="px-4 py-3">
                          {s.shared ? <Badge tone="info">Shared</Badge> : 'Local'}
                        </td>
                        {isAdmin && (
                          <td className="px-4 py-3 text-right">
                            <Button
                              size="sm"
                              variant="danger"
                              onClick={() => setDeleteStorageTarget(storageName)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>

          <Modal
            open={addStorageOpen}
            onClose={() => setAddStorageOpen(false)}
            title="Add Datacenter Storage"
            maxWidth="max-w-lg"
          >
            <form onSubmit={handleAddStorage} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <Input
                  label="Storage ID"
                  placeholder="e.g. nas-backups"
                  value={stId}
                  onChange={(e) => setStId(e.target.value)}
                  required
                />
                <Select
                  label="Storage Type"
                  value={stType}
                  onChange={(e) => setStType(e.target.value as 'dir' | 'nfs' | 'cifs' | 'pbs')}
                >
                  <option value="nfs">NFS</option>
                  <option value="cifs">SMB / CIFS</option>
                  <option value="pbs">Proxmox Backup Server (PBS)</option>
                  <option value="dir">Directory</option>
                </Select>
              </div>
              <Input
                label="Content Types (comma-separated)"
                value={stContent}
                onChange={(e) => setStContent(e.target.value)}
                required
              />
              {stType === 'dir' && (
                <Input
                  label="Directory Path"
                  placeholder="/mnt/storage"
                  value={stPath}
                  onChange={(e) => setStPath(e.target.value)}
                  required
                />
              )}
              {stType !== 'dir' && (
                <Input
                  label="Server Host / IP"
                  placeholder="192.0.2.20"
                  value={stServer}
                  onChange={(e) => setStServer(e.target.value)}
                  required
                />
              )}
              {stType === 'nfs' && (
                <Input
                  label="NFS Export Path"
                  placeholder="/export/proxmox"
                  value={stExport}
                  onChange={(e) => setStExport(e.target.value)}
                  required
                />
              )}
              {stType === 'cifs' && (
                <Input
                  label="SMB Share Name"
                  placeholder="proxmox"
                  value={stShare}
                  onChange={(e) => setStShare(e.target.value)}
                  required
                />
              )}
              {stType === 'pbs' && (
                <>
                  <Input
                    label="PBS Datastore"
                    placeholder="backups"
                    value={stDatastore}
                    onChange={(e) => setStDatastore(e.target.value)}
                    required
                  />
                  <Input
                    label="TLS Fingerprint (optional)"
                    placeholder="aa:bb:cc:..."
                    value={stFingerprint}
                    onChange={(e) => setStFingerprint(e.target.value)}
                  />
                </>
              )}
              {(stType === 'cifs' || stType === 'pbs') && (
                <div className="grid grid-cols-2 gap-3">
                  <Input
                    label="Username"
                    placeholder={stType === 'pbs' ? 'backup@pbs' : 'smbuser'}
                    value={stUser}
                    onChange={(e) => setStUser(e.target.value)}
                  />
                  <Input
                    label="Password / Token"
                    type="password"
                    value={stPass}
                    onChange={(e) => setStPass(e.target.value)}
                  />
                </div>
              )}
              <div className="pt-2 flex justify-end gap-2">
                <Button variant="secondary" type="button" onClick={() => setAddStorageOpen(false)}>
                  Cancel
                </Button>
                <Button variant="primary" type="submit" loading={storageSaving}>
                  Add Storage
                </Button>
              </div>
            </form>
          </Modal>

          <ConfirmDialog
            open={Boolean(deleteStorageTarget)}
            onClose={() => setDeleteStorageTarget(null)}
            onConfirm={() => void handleDeleteStorage()}
            title="Delete Storage Configuration"
            message={`Remove storage '${deleteStorageTarget}' from Proxmox VE datacenter configuration? (Underlying data on the storage target is not erased.)`}
            confirmLabel="Delete Storage"
            loading={storageSaving}
          />
        </div>
      )}

      {tab === 'backups' && (
        <div className="space-y-3">
          {isAdmin && (
            <div className="flex justify-end">
              <Button variant="primary" size="sm" onClick={() => setBackupModalOpen(true)}>
                <Plus className="h-3.5 w-3.5" /> Add Backup Job
              </Button>
            </div>
          )}
          <Card padding="p-0" className="overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-4 py-3 font-medium">ID</th>
                  <th className="px-4 py-3 font-medium">Schedule</th>
                  <th className="px-4 py-3 font-medium">Storage</th>
                  <th className="px-4 py-3 font-medium">Mode</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {backups.map((b) => (
                  <tr key={String(b.id)}>
                    <td className="px-4 py-3 font-mono-code text-[var(--text-primary)]">{String(b.id)}</td>
                    <td className="px-4 py-3 font-mono-code text-[var(--text-secondary)]">{String(b.schedule || '—')}</td>
                    <td className="px-4 py-3 text-[var(--text-secondary)]">{String(b.storage || '—')}</td>
                    <td className="px-4 py-3 text-[var(--text-secondary)]">{String(b.mode || 'snapshot')}</td>
                    <td className="px-4 py-3">
                      <Badge tone={b.enabled !== 0 ? 'success' : 'neutral'}>
                        {b.enabled !== 0 ? 'Enabled' : 'Disabled'}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {isAdmin && (
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() =>
                            void pveMutate(activeCluster.id, 'DELETE', `/cluster/backup/${b.id}`)
                              .then(() => {
                                toast('Backup job removed', 'success');
                                setBackups((prev) => prev.filter((item) => item.id !== b.id));
                              })
                              .catch((err) => toast(err.message, 'error'))
                          }
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
                {backups.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-[var(--text-muted)]">
                      No scheduled backup jobs
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </Card>

          <Modal open={backupModalOpen} onClose={() => setBackupModalOpen(false)} title="Create Backup Job">
            <div className="space-y-3">
              {backupStorages.length > 0 ? (
                <Select
                  label="Target Storage"
                  value={bkStorage}
                  onChange={(e) => setBkStorage(e.target.value)}
                >
                  {backupStorages.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </Select>
              ) : (
                <Input label="Target Storage" value={bkStorage} onChange={(e) => setBkStorage(e.target.value)} />
              )}
              <Input label="Cron Schedule" value={bkSchedule} onChange={(e) => setBkSchedule(e.target.value)} />
              <Select label="Mode" value={bkMode} onChange={(e) => setBkMode(e.target.value)}>
                <option value="snapshot">Snapshot</option>
                <option value="suspend">Suspend</option>
                <option value="stop">Stop</option>
              </Select>
              <div className="pt-1">
                <Switch checked={bkAll} onChange={setBkAll} label="Backup all guests" />
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <Button variant="secondary" onClick={() => setBackupModalOpen(false)}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  onClick={() =>
                    void pveMutate(activeCluster.id, 'POST', '/cluster/backup', {
                      storage: bkStorage,
                      schedule: bkSchedule,
                      mode: bkMode,
                      all: bkAll ? 1 : 0,
                      enabled: 1,
                    })
                      .then(() => {
                        toast('Backup job created', 'success');
                        setBackupModalOpen(false);
                        void loadTabData('backups');
                      })
                      .catch((err) => toast(err.message, 'error'))
                  }
                >
                  Create Job
                </Button>
              </div>
            </div>
          </Modal>
        </div>
      )}

      {tab === 'firewall' && (
        <FirewallPanel
          clusterId={activeCluster.id}
          basePath="/cluster/firewall"
          scope="datacenter"
          title="Datacenter Firewall"
          canEdit={isAdmin}
        />
      )}

      {tab === 'permissions' && isAdmin && (
        <div className="space-y-4">
          <div className="flex flex-wrap justify-end gap-2">
            <Button size="sm" onClick={() => setAddPveUserOpen(true)}>
              <UserPlus className="h-3.5 w-3.5" /> Add PVE User
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setTokUserId(String(pveUsers[0]?.userid || 'root@pam'));
                setTokName('');
                setTokComment('');
                setTokPrivsep(true);
                setCreatedToken(null);
                setAddTokenOpen(true);
              }}
            >
              <KeyRound className="h-3.5 w-3.5" /> Create API Token
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                setAclPath('/');
                setAclUser(String(pveUsers[0]?.userid || ''));
                setAclRole(String(pveRoles[0]?.roleid || 'PVEAuditor'));
                setAclPropagate(true);
                setAddAclOpen(true);
              }}
            >
              <Shield className="h-3.5 w-3.5" /> Add ACL
            </Button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card padding="p-0" className="overflow-hidden">
              <div className="border-b border-[var(--border-subtle)] px-4 py-3 text-sm font-semibold">
                Proxmox VE Users ({pveUsers.length})
              </div>
              <div className="divide-y divide-[var(--border-subtle)] max-h-96 overflow-y-auto">
                {pveUsers.map((u) => (
                  <div key={String(u.userid)} className="px-4 py-2.5 flex items-center justify-between text-xs gap-2">
                    <div className="min-w-0">
                      <div className="font-mono-code font-medium text-[var(--text-primary)] truncate">
                        {String(u.userid)}
                      </div>
                      {Boolean(u.comment || u.email) && (
                        <div className="text-[11px] text-[var(--text-muted)] truncate">
                          {[u.email, u.comment].filter(Boolean).map(String).join(' · ')}
                        </div>
                      )}
                    </div>
                    <Badge tone={u.enable !== 0 ? 'success' : 'neutral'}>
                      {u.enable !== 0 ? 'Enabled' : 'Disabled'}
                    </Badge>
                  </div>
                ))}
              </div>
            </Card>
            <Card padding="p-0" className="overflow-hidden">
              <div className="border-b border-[var(--border-subtle)] px-4 py-3 text-sm font-semibold">
                ACLs ({pveAcl.length}) & Roles ({pveRoles.length})
              </div>
              <div className="divide-y divide-[var(--border-subtle)] max-h-96 overflow-y-auto">
                {pveAcl.map((a, i) => (
                  <div key={i} className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div className="font-mono-code text-[var(--text-secondary)] truncate">
                      {String(a.path)} → {String(a.ugid)}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Badge tone="accent">{String(a.roleid)}</Badge>
                      <Button size="sm" variant="danger" onClick={() => void handleDeleteAcl(a)}>
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  </div>
                ))}
                {pveAcl.length === 0 && (
                  <div className="p-6 text-center text-xs text-[var(--text-muted)]">No ACL entries</div>
                )}
              </div>
            </Card>
          </div>

          <Modal open={addPveUserOpen} onClose={() => setAddPveUserOpen(false)} title="Add Proxmox VE User">
            <form onSubmit={handleAddPveUser} className="space-y-3">
              <Input
                label="User ID (user@realm)"
                placeholder="auditor@pve"
                value={pveUserId}
                onChange={(e) => setPveUserId(e.target.value)}
                required
              />
              <Input
                label="Password (for @pve realm)"
                type="password"
                value={pveUserPassword}
                onChange={(e) => setPveUserPassword(e.target.value)}
              />
              <Input
                label="Email (optional)"
                type="email"
                value={pveUserEmail}
                onChange={(e) => setPveUserEmail(e.target.value)}
              />
              <Input
                label="Comment (optional)"
                value={pveUserComment}
                onChange={(e) => setPveUserComment(e.target.value)}
              />
              <div className="pt-2 flex justify-end gap-2">
                <Button variant="secondary" type="button" onClick={() => setAddPveUserOpen(false)}>
                  Cancel
                </Button>
                <Button variant="primary" type="submit" loading={permBusy}>
                  Create User
                </Button>
              </div>
            </form>
          </Modal>

          <Modal
            open={addTokenOpen}
            onClose={() => setAddTokenOpen(false)}
            title={createdToken ? 'API Token Created — Copy Secret Now' : 'Generate Proxmox API Token'}
          >
            {createdToken ? (
              <div className="space-y-3">
                <p className="text-xs text-[var(--text-secondary)]">
                  Copy this API token secret now — Proxmox VE only shows it once.
                </p>
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3 space-y-2 text-xs font-mono-code">
                  <div>
                    <span className="text-[var(--text-muted)]">Token ID: </span>
                    <span className="text-[var(--text-primary)]">{createdToken.fullId}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="break-all text-emerald-400">{createdToken.value}</span>
                    <Button
                      size="sm"
                      onClick={() => {
                        void navigator.clipboard.writeText(createdToken.value);
                        toast('Token secret copied', 'success');
                      }}
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
                <div className="flex justify-end">
                  <Button variant="primary" size="sm" onClick={() => setAddTokenOpen(false)}>
                    Done
                  </Button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleCreatePveToken} className="space-y-3">
                <Select label="User" value={tokUserId} onChange={(e) => setTokUserId(e.target.value)}>
                  {pveUsers.map((u) => (
                    <option key={String(u.userid)} value={String(u.userid)}>
                      {String(u.userid)}
                    </option>
                  ))}
                </Select>
                <Input
                  label="Token Name"
                  placeholder="e.g. vex-ro"
                  value={tokName}
                  onChange={(e) => setTokName(e.target.value)}
                  required
                />
                <Input
                  label="Comment (optional)"
                  value={tokComment}
                  onChange={(e) => setTokComment(e.target.value)}
                />
                <Switch
                  checked={tokPrivsep}
                  onChange={setTokPrivsep}
                  label="Privilege Separation (token requires its own ACLs)"
                />
                <div className="pt-2 flex justify-end gap-2">
                  <Button variant="secondary" type="button" onClick={() => setAddTokenOpen(false)}>
                    Cancel
                  </Button>
                  <Button variant="primary" type="submit" loading={permBusy}>
                    Generate Token
                  </Button>
                </div>
              </form>
            )}
          </Modal>

          <Modal open={addAclOpen} onClose={() => setAddAclOpen(false)} title="Add Proxmox ACL Entry">
            <form onSubmit={handleAddAcl} className="space-y-3">
              <Input
                label="Path"
                placeholder="/ or /vms/100"
                value={aclPath}
                onChange={(e) => setAclPath(e.target.value)}
                required
              />
              <Input
                label="User ID"
                placeholder="auditor@pve"
                value={aclUser}
                onChange={(e) => setAclUser(e.target.value)}
                required
              />
              <Select label="Role" value={aclRole} onChange={(e) => setAclRole(e.target.value)}>
                {pveRoles.map((r) => (
                  <option key={String(r.roleid)} value={String(r.roleid)}>
                    {String(r.roleid)}
                  </option>
                ))}
              </Select>
              <Switch checked={aclPropagate} onChange={setAclPropagate} label="Propagate to child paths" />
              <div className="pt-2 flex justify-end gap-2">
                <Button variant="secondary" type="button" onClick={() => setAddAclOpen(false)}>
                  Cancel
                </Button>
                <Button variant="primary" type="submit" loading={permBusy}>
                  Add ACL
                </Button>
              </div>
            </form>
          </Modal>
        </div>
      )}

      {tab === 'ha' && (
        <Card padding="p-0" className="overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
              <tr>
                <th className="px-4 py-3 font-medium">SID</th>
                <th className="px-4 py-3 font-medium">State</th>
                <th className="px-4 py-3 font-medium">Group</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {haResources.map((h, i) => (
                <tr key={i}>
                  <td className="px-4 py-3 font-mono-code">{String(h.sid)}</td>
                  <td className="px-4 py-3">{String(h.state || '—')}</td>
                  <td className="px-4 py-3">{String(h.group || '—')}</td>
                </tr>
              ))}
              {haResources.length === 0 && (
                <tr>
                  <td colSpan={3} className="px-4 py-8 text-center text-[var(--text-muted)]">
                    No HA resources configured
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </Card>
      )}

      {tab === 'options' && (
        <Card>
          <h3 className="text-sm font-semibold mb-3">Datacenter Options</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {Object.entries(dcOptions).map(([k, v]) => (
              <div
                key={k}
                className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2"
              >
                <span className="font-mono-code text-[var(--text-secondary)]">{k}</span>
                <span className="font-mono-code text-[var(--text-primary)]">{String(v)}</span>
              </div>
            ))}
            {Object.keys(dcOptions).length === 0 && (
              <div className="text-[var(--text-muted)]">No custom datacenter options set</div>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
