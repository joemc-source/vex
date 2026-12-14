import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  Activity,
  Download,
  Edit2,
  FileText,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Server,
  Terminal,
  Trash2,
} from 'lucide-react';
import { useCluster } from '../contexts/ClusterContext';
import { useAuth } from '../contexts/AuthContext';
import { useTaskTracker } from '../contexts/TaskTrackerContext';
import { pveGet, pveMutate } from '../lib/api';
import { formatBytes, formatDateTime, formatUptime } from '../lib/format';
import type { NodeTemperatureSnapshot } from '../types';
import { RrdCharts } from '../components/charts/RrdCharts';
import { XtermConsole } from '../components/console/XtermConsole';
import { FirewallPanel } from '../components/firewall/FirewallPanel';
import { NodeUpgradePanel } from '../components/updates/NodeUpgradePanel';
import { WorkloadsTable } from '../components/workloads/WorkloadsTable';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  GaugeRing,
  Input,
  Modal,
  Select,
  StatusDot,
  Switch,
  Tabs,
  useToast,
} from '../components/ui';

type DiskSubTab = 'physical' | 'lvm' | 'lvmthin' | 'zfs' | 'directory';

export function NodePage() {
  const { node = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const { activeCluster, resources } = useCluster();
  const { user } = useAuth();
  const { trackTask, openTaskLog } = useTaskTracker();
  const { toast } = useToast();

  const urlTab = searchParams.get('tab');
  const [tab, setTab] = useState(urlTab || 'summary');
  const [status, setStatus] = useState<Record<string, unknown> | null>(null);
  const [tempSnapshot, setTempSnapshot] = useState<NodeTemperatureSnapshot | null>(null);
  const [services, setServices] = useState<Array<Record<string, unknown>>>([]);
  const [networks, setNetworks] = useState<Array<Record<string, unknown>>>([]);
  const [disks, setDisks] = useState<Array<Record<string, unknown>>>([]);
  const [lvmData, setLvmData] = useState<Array<Record<string, unknown>>>([]);
  const [lvmThinData, setLvmThinData] = useState<Array<Record<string, unknown>>>([]);
  const [zfsPools, setZfsPools] = useState<Array<Record<string, unknown>>>([]);
  const [dirStorages, setDirStorages] = useState<Array<Record<string, unknown>>>([]);
  const [diskSubTab, setDiskSubTab] = useState<DiskSubTab>('physical');
  const [updates, setUpdates] = useState<Array<Record<string, unknown>>>([]);
  const [dnsCfg, setDnsCfg] = useState<Record<string, unknown>>({});
  const [syslog, setSyslog] = useState<Array<{ n: number; t: string }>>([]);
  const [tasks, setTasks] = useState<Array<Record<string, unknown>>>([]);
  const [powerConfirm, setPowerConfirm] = useState<'reboot' | 'shutdown' | null>(null);

  // SMART modal state
  const [smartDisk, setSmartDisk] = useState<string | null>(null);
  const [smartLoading, setSmartLoading] = useState(false);
  const [smartData, setSmartData] = useState<Record<string, unknown> | null>(null);

  // APT Upgrade & Changelog modals
  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false);
  const [changelogPkg, setChangelogPkg] = useState<string | null>(null);
  const [changelogText, setChangelogText] = useState('');
  const [changelogLoading, setChangelogLoading] = useState(false);

  // Network CRUD modal state
  const [netModalOpen, setNetModalOpen] = useState(false);
  const [editingIface, setEditingIface] = useState<string | null>(null);
  const [netIface, setNetIface] = useState('vmbr1');
  const [netType, setNetType] = useState<'bridge' | 'bond' | 'vlan'>('bridge');
  const [netCidr, setNetCidr] = useState('');
  const [netGateway, setNetGateway] = useState('');
  const [netBridgePorts, setNetBridgePorts] = useState('');
  const [netSlaves, setNetSlaves] = useState('');
  const [netBondMode, setNetBondMode] = useState('active-backup');
  const [netVlanRawDev, setNetVlanRawDev] = useState('');
  const [netVlanAware, setNetVlanAware] = useState(false);
  const [netAutostart, setNetAutostart] = useState(true);
  const [netComments, setNetComments] = useState('');
  const [netSaving, setNetSaving] = useState(false);
  const [deleteIfaceTarget, setDeleteIfaceTarget] = useState<string | null>(null);

  const targetKey = `${activeCluster?.id ?? ''}:${node}`;
  const targetKeyRef = useRef(targetKey);
  targetKeyRef.current = targetKey;

  const nodeGuests = useMemo(
    () =>
      resources
        .filter((r) => (r.type === 'qemu' || r.type === 'lxc') && r.node === node)
        .sort((a, b) => (a.vmid ?? 0) - (b.vmid ?? 0)),
    [resources, node]
  );

  const handleTabChange = useCallback(
    (nextTab: string) => {
      setTab(nextTab);
      const next = new URLSearchParams(searchParams);
      if (nextTab === 'summary') {
        next.delete('tab');
      } else {
        next.set('tab', nextTab);
      }
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams]
  );

  // Clear stale per-node state when switching nodes or clusters
  useEffect(() => {
    setStatus(null);
    setTempSnapshot(null);
    setServices([]);
    setNetworks([]);
    setDisks([]);
    setLvmData([]);
    setLvmThinData([]);
    setZfsPools([]);
    setDirStorages([]);
    setUpdates([]);
    setDnsCfg({});
    setSyslog([]);
    setTasks([]);
  }, [activeCluster?.id, node]);

  // Sync active tab with ?tab= query param and route changes
  useEffect(() => {
    setTab(urlTab || 'summary');
  }, [urlTab, node]);

  const loadSummary = useCallback(async () => {
    if (!activeCluster || !node) return;
    const reqKey = `${activeCluster.id}:${node}`;
    try {
      const s = await pveGet<Record<string, unknown>>(
        activeCluster.id,
        `/nodes/${encodeURIComponent(node)}/status`
      );
      if (targetKeyRef.current !== reqKey) return;
      setStatus(s);
    } catch {
      // ignore
    }
  }, [activeCluster, node]);

  const loadNetworks = useCallback(async () => {
    if (!activeCluster || !node) return;
    try {
      const d = await pveGet<Array<Record<string, unknown>>>(
        activeCluster.id,
        `/nodes/${encodeURIComponent(node)}/network`
      );
      setNetworks(Array.isArray(d) ? d : []);
    } catch {
      // ignore
    }
  }, [activeCluster, node]);

  const loadUpdates = useCallback(async () => {
    if (!activeCluster || !node) return;
    try {
      const d = await pveGet<Array<Record<string, unknown>>>(
        activeCluster.id,
        `/nodes/${encodeURIComponent(node)}/apt/update`
      );
      setUpdates(Array.isArray(d) ? d : []);
    } catch {
      // ignore
    }
  }, [activeCluster, node]);

  const handleUpgradeComplete = useCallback(() => {
    void loadUpdates();
  }, [loadUpdates]);

  const handleUpgradeClose = useCallback(() => {
    setUpgradeModalOpen(false);
    void loadUpdates();
  }, [loadUpdates]);

  const handleUpgradeRequestReboot = useCallback(() => {
    setUpgradeModalOpen(false);
    setPowerConfirm('reboot');
  }, []);

  useEffect(() => {
    void loadSummary();
    const timer = setInterval(() => {
      if (document.hidden) return;
      void loadSummary();
    }, 5000);
    return () => clearInterval(timer);
  }, [loadSummary]);

  useEffect(() => {
    if (!activeCluster || !node) return;
    let cancelled = false;
    const base = `/nodes/${encodeURIComponent(node)}`;
    if (tab === 'services') {
      pveGet<Array<Record<string, unknown>>>(activeCluster.id, `${base}/services`)
        .then((d) => {
          if (!cancelled) setServices(Array.isArray(d) ? d : []);
        })
        .catch(() => {});
    } else if (tab === 'network') {
      void loadNetworks();
    } else if (tab === 'disks') {
      if (diskSubTab === 'physical') {
        pveGet<Array<Record<string, unknown>>>(activeCluster.id, `${base}/disks/list`)
          .then((d) => {
            if (!cancelled) setDisks(Array.isArray(d) ? d : []);
          })
          .catch(() => {});
      } else if (diskSubTab === 'lvm') {
        pveGet<{ children?: Array<Record<string, unknown>> }>(activeCluster.id, `${base}/disks/lvm`)
          .then((d) => {
            if (!cancelled) setLvmData(Array.isArray(d?.children) ? d.children : []);
          })
          .catch(() => {});
      } else if (diskSubTab === 'lvmthin') {
        pveGet<Array<Record<string, unknown>>>(activeCluster.id, `${base}/disks/lvmthin`)
          .then((d) => {
            if (!cancelled) setLvmThinData(Array.isArray(d) ? d : []);
          })
          .catch(() => {});
      } else if (diskSubTab === 'zfs') {
        pveGet<Array<Record<string, unknown>>>(activeCluster.id, `${base}/disks/zfs`)
          .then((d) => {
            if (!cancelled) setZfsPools(Array.isArray(d) ? d : []);
          })
          .catch(() => {});
      } else if (diskSubTab === 'directory') {
        pveGet<Array<Record<string, unknown>>>(activeCluster.id, `${base}/disks/directory`)
          .then((d) => {
            if (!cancelled) setDirStorages(Array.isArray(d) ? d : []);
          })
          .catch(() => {});
      }
    } else if (tab === 'updates') {
      void loadUpdates();
    } else if (tab === 'dns') {
      pveGet<Record<string, unknown>>(activeCluster.id, `${base}/dns`)
        .then((d) => {
          if (!cancelled) setDnsCfg(d || {});
        })
        .catch(() => {});
    } else if (tab === 'syslog') {
      pveGet<Array<{ n: number; t: string }>>(activeCluster.id, `${base}/syslog`, { limit: 200 })
        .then((d) => {
          if (!cancelled) setSyslog(Array.isArray(d) ? d : []);
        })
        .catch(() => {});
    } else if (tab === 'tasks') {
      pveGet<Array<Record<string, unknown>>>(activeCluster.id, `${base}/tasks`, { limit: 50 })
        .then((d) => {
          if (!cancelled) setTasks(Array.isArray(d) ? d : []);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [activeCluster, node, tab, diskSubTab, loadNetworks, loadUpdates]);

  if (!activeCluster) return null;

  const isAdmin = user?.role === 'admin';
  const canOperate = isAdmin || user?.role === 'operator';
  const cpuInfo = (status?.cpuinfo as Record<string, unknown> | undefined) || {};
  const memInfo = (status?.memory as Record<string, number> | undefined) || {};
  const rootfs = (status?.rootfs as Record<string, number> | undefined) || {};
  const cpuPct = (Number(status?.cpu) || 0) * 100;
  const memPct = memInfo.total ? (memInfo.used / memInfo.total) * 100 : 0;
  const diskPct = rootfs.total ? (rootfs.used / rootfs.total) * 100 : 0;
  const headlineTemp =
    tempSnapshot?.cpuTemp ?? tempSnapshot?.diskTemp ?? tempSnapshot?.maxTemp ?? null;
  const tempSubParts: string[] = [];
  if (tempSnapshot?.cpuTemp !== null && tempSnapshot?.cpuTemp !== undefined) {
    tempSubParts.push(`CPU ${tempSnapshot.cpuTemp}°C`);
  }
  if (tempSnapshot?.boardTemp !== null && tempSnapshot?.boardTemp !== undefined) {
    tempSubParts.push(`Board ${tempSnapshot.boardTemp}°C`);
  }
  if (tempSnapshot?.diskTemp !== null && tempSnapshot?.diskTemp !== undefined) {
    tempSubParts.push(`Disk ${tempSnapshot.diskTemp}°C`);
  }
  const tempSublabel =
    tempSubParts.length > 0
      ? tempSubParts.join(' · ')
      : tempSnapshot?.sshError
        ? 'SSH sensor error'
        : tempSnapshot
          ? 'No sensors detected'
          : 'Reading sensors…';

  const serviceAction = async (svc: string, cmd: 'start' | 'stop' | 'restart' | 'reload') => {
    try {
      const upid = await pveMutate(
        activeCluster.id,
        'POST',
        `/nodes/${encodeURIComponent(node)}/services/${encodeURIComponent(svc)}/${cmd}`,
        {}
      );
      trackTask(activeCluster.id, node, upid, `Service ${svc} (${cmd})`);
      toast(`Service ${svc}: ${cmd} queued`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Service action failed', 'error');
    }
  };

  const openSmartModal = async (devpath: string) => {
    setSmartDisk(devpath);
    setSmartData(null);
    setSmartLoading(true);
    try {
      const data = await pveGet<Record<string, unknown>>(
        activeCluster.id,
        `/nodes/${encodeURIComponent(node)}/disks/smart`,
        { disk: devpath }
      );
      setSmartData(data || {});
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to fetch SMART data', 'error');
      setSmartDisk(null);
    } finally {
      setSmartLoading(false);
    }
  };

  const openCreateNetwork = () => {
    setEditingIface(null);
    setNetIface('vmbr1');
    setNetType('bridge');
    setNetCidr('');
    setNetGateway('');
    setNetBridgePorts('');
    setNetSlaves('');
    setNetBondMode('active-backup');
    setNetVlanRawDev('');
    setNetVlanAware(false);
    setNetAutostart(true);
    setNetComments('');
    setNetModalOpen(true);
  };

  const openEditNetwork = (n: Record<string, unknown>) => {
    const iface = String(n.iface);
    const t = String(n.type || 'bridge');
    setEditingIface(iface);
    setNetIface(iface);
    setNetType(t === 'bond' || t === 'vlan' ? t : 'bridge');
    setNetCidr(String(n.cidr || n.address || ''));
    setNetGateway(String(n.gateway || ''));
    setNetBridgePorts(String(n.bridge_ports || ''));
    setNetSlaves(String(n.slaves || ''));
    setNetBondMode(String(n.bond_mode || 'active-backup'));
    setNetVlanRawDev(String(n['vlan-raw-device'] || ''));
    setNetVlanAware(Boolean(n.bridge_vlan_aware));
    setNetAutostart(n.autostart !== 0);
    setNetComments(String(n.comments || '').trim());
    setNetModalOpen(true);
  };

  const handleSaveNetwork = async (e: React.FormEvent) => {
    e.preventDefault();
    setNetSaving(true);
    try {
      const payload: Record<string, unknown> = {
        type: netType,
        autostart: netAutostart ? 1 : 0,
      };
      if (netCidr.trim()) payload.cidr = netCidr.trim();
      if (netGateway.trim()) payload.gateway = netGateway.trim();
      if (netComments.trim()) payload.comments = netComments.trim();

      if (netType === 'bridge') {
        if (netBridgePorts.trim()) payload.bridge_ports = netBridgePorts.trim();
        payload.bridge_vlan_aware = netVlanAware ? 1 : 0;
      } else if (netType === 'bond') {
        if (netSlaves.trim()) payload.slaves = netSlaves.trim();
        payload.bond_mode = netBondMode;
      } else if (netType === 'vlan') {
        if (netVlanRawDev.trim()) payload['vlan-raw-device'] = netVlanRawDev.trim();
      }

      if (editingIface) {
        await pveMutate(
          activeCluster.id,
          'PUT',
          `/nodes/${encodeURIComponent(node)}/network/${encodeURIComponent(editingIface)}`,
          payload
        );
        toast(`Interface '${editingIface}' updated (click Apply to activate)`, 'success');
      } else {
        await pveMutate(activeCluster.id, 'POST', `/nodes/${encodeURIComponent(node)}/network`, {
          iface: netIface.trim(),
          ...payload,
        });
        toast(`Interface '${netIface}' created (click Apply to activate)`, 'success');
      }
      setNetModalOpen(false);
      void loadNetworks();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save network interface', 'error');
    } finally {
      setNetSaving(false);
    }
  };

  const handleDeleteNetwork = async () => {
    if (!deleteIfaceTarget) return;
    setNetSaving(true);
    try {
      await pveMutate(
        activeCluster.id,
        'DELETE',
        `/nodes/${encodeURIComponent(node)}/network/${encodeURIComponent(deleteIfaceTarget)}`
      );
      toast(`Interface '${deleteIfaceTarget}' marked for removal (click Apply to activate)`, 'info');
      setDeleteIfaceTarget(null);
      void loadNetworks();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to delete interface', 'error');
    } finally {
      setNetSaving(false);
    }
  };

  const nodeTabs = [
    { id: 'summary', label: 'Summary' },
    ...(isAdmin ? [{ id: 'shell', label: 'Shell' }] : []),
    { id: 'services', label: 'Services' },
    { id: 'network', label: 'Network' },
    { id: 'disks', label: 'Disks' },
    { id: 'updates', label: 'Updates' },
    { id: 'dns', label: 'DNS' },
    ...(canOperate ? [{ id: 'syslog', label: 'Syslog' }] : []),
    { id: 'firewall', label: 'Firewall' },
    { id: 'tasks', label: 'Tasks' },
  ];

  const smartAttributes = Array.isArray(smartData?.attributes)
    ? (smartData.attributes as Array<Record<string, unknown>>)
    : [];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 text-sky-400">
            <Server className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-bold text-[var(--text-primary)]">{node}</h1>
              <StatusDot status="online" />
              {Boolean(status?.pveversion) && <Badge tone="accent">PVE {String(status?.pveversion)}</Badge>}
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              Uptime: {formatUptime(Number(status?.uptime))} · Kernel: {String(status?.kversion || '—')}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {isAdmin && (
            <Button size="sm" onClick={() => handleTabChange('shell')}>
              <Terminal className="h-3.5 w-3.5" /> Shell
            </Button>
          )}
          {isAdmin && (
            <>
              <Button size="sm" onClick={() => setPowerConfirm('reboot')}>
                <RotateCcw className="h-3.5 w-3.5" /> Reboot
              </Button>
              <Button size="sm" variant="danger" onClick={() => setPowerConfirm('shutdown')}>
                <Power className="h-3.5 w-3.5" /> Shutdown
              </Button>
            </>
          )}
        </div>
      </div>

      <Tabs active={tab} onChange={handleTabChange} tabs={nodeTabs} />

      {tab === 'summary' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <Card>
              <GaugeRing
                value={cpuPct}
                label="CPU Utilization"
                sublabel={`${String(cpuInfo.cpus || '—')} cores (${String(cpuInfo.model || '')})`}
              />
            </Card>
            <Card>
              <GaugeRing
                value={memPct}
                label="RAM Usage"
                sublabel={`${formatBytes(memInfo.used)} / ${formatBytes(memInfo.total)}`}
              />
            </Card>
            <Card>
              <GaugeRing
                value={diskPct}
                label="Root Filesystem"
                sublabel={`${formatBytes(rootfs.used)} / ${formatBytes(rootfs.total)}`}
              />
            </Card>
            <Card>
              <GaugeRing
                value={headlineTemp ?? 0}
                displayValue={headlineTemp !== null ? `${Math.round(headlineTemp)}°C` : '—'}
                thresholds={[70, 85]}
                label="Temperature"
                sublabel={tempSublabel}
              />
            </Card>
          </div>

          <RrdCharts
            clusterId={activeCluster.id}
            apiPath={`/nodes/${encodeURIComponent(node)}/rrddata`}
            temperatureEndpoint={`/api/pve/${encodeURIComponent(activeCluster.id)}/nodes/${encodeURIComponent(node)}/temperatures`}
            onTemperatureUpdate={setTempSnapshot}
          />

          <WorkloadsTable
            guests={nodeGuests}
            title={`VMs & Containers on ${node}`}
            showNodeColumn={false}
            scopeKey={targetKey}
            emptyMessage={`No virtual machines or containers on ${node}`}
          />
        </div>
      )}

      {tab === 'shell' && canOperate && (
        <XtermConsole clusterId={activeCluster.id} node={node} guestType="node" />
      )}

      {tab === 'services' && (
        <Card padding="p-0" className="overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
              <tr>
                <th className="px-4 py-3 font-medium">Service</th>
                <th className="px-4 py-3 font-medium">Description</th>
                <th className="px-4 py-3 font-medium">State</th>
                <th className="px-4 py-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {services.map((s) => (
                <tr key={String(s.service)}>
                  <td className="px-4 py-2.5 font-mono-code font-medium text-[var(--text-primary)]">
                    {String(s.name || s.service)}
                  </td>
                  <td className="px-4 py-2.5 text-[var(--text-secondary)]">{String(s.desc || '—')}</td>
                  <td className="px-4 py-2.5">
                    <Badge tone={s.state === 'running' ? 'success' : 'neutral'}>
                      {String(s.state || 'unknown')}
                    </Badge>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {isAdmin && (
                      <div className="inline-flex gap-1">
                        <Button size="sm" onClick={() => void serviceAction(String(s.service), 'restart')}>
                          Restart
                        </Button>
                        <Button size="sm" onClick={() => void serviceAction(String(s.service), 'stop')}>
                          Stop
                        </Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {tab === 'network' && (
        <div className="space-y-3">
          {isAdmin && (
            <div className="flex flex-wrap justify-between items-center gap-2">
              <Button size="sm" variant="primary" onClick={openCreateNetwork}>
                <Plus className="h-3.5 w-3.5" /> Create Interface
              </Button>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() =>
                    void pveMutate(activeCluster.id, 'PUT', `/nodes/${encodeURIComponent(node)}/network`, {})
                      .then((upid) => {
                        trackTask(activeCluster.id, node, upid, `Apply Network Config (${node})`);
                        toast('Network configuration applied', 'success');
                        void loadNetworks();
                      })
                      .catch((err) => toast(err.message, 'error'))
                  }
                >
                  Apply Network Config
                </Button>
                <Button
                  size="sm"
                  onClick={() =>
                    void pveMutate(activeCluster.id, 'DELETE', `/nodes/${encodeURIComponent(node)}/network`)
                      .then(() => {
                        toast('Pending network changes reverted', 'info');
                        void loadNetworks();
                      })
                      .catch((err) => toast(err.message, 'error'))
                  }
                >
                  Revert
                </Button>
              </div>
            </div>
          )}
          <Card padding="p-0" className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-3 font-medium">Interface</th>
                    <th className="px-4 py-3 font-medium">Type</th>
                    <th className="px-4 py-3 font-medium">Active</th>
                    <th className="px-4 py-3 font-medium">Address / CIDR</th>
                    <th className="px-4 py-3 font-medium">Gateway</th>
                    <th className="px-4 py-3 font-medium">Ports / Slaves</th>
                    {isAdmin && <th className="px-4 py-3 font-medium text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {networks.map((n) => (
                    <tr key={String(n.iface)}>
                      <td className="px-4 py-2.5 font-mono-code font-semibold text-[var(--text-primary)]">
                        {String(n.iface)}
                      </td>
                      <td className="px-4 py-2.5 text-[var(--text-secondary)]">{String(n.type)}</td>
                      <td className="px-4 py-2.5">
                        <Badge tone={n.active ? 'success' : 'neutral'}>{n.active ? 'Up' : 'Down'}</Badge>
                      </td>
                      <td className="px-4 py-2.5 font-mono-code">{String(n.cidr || n.address || '—')}</td>
                      <td className="px-4 py-2.5 font-mono-code text-[var(--text-secondary)]">
                        {String(n.gateway || '—')}
                      </td>
                      <td className="px-4 py-2.5 font-mono-code text-[var(--text-secondary)]">
                        {String(n.bridge_ports || n.slaves || n['vlan-raw-device'] || '—')}
                      </td>
                      {isAdmin && (
                        <td className="px-4 py-2.5 text-right">
                          <div className="inline-flex items-center gap-1">
                            <Button size="sm" onClick={() => openEditNetwork(n)}>
                              <Edit2 className="h-3 w-3" />
                            </Button>
                            {String(n.type) !== 'eth' && (
                              <Button
                                size="sm"
                                variant="danger"
                                onClick={() => setDeleteIfaceTarget(String(n.iface))}
                              >
                                <Trash2 className="h-3 w-3" />
                              </Button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Modal
            open={netModalOpen}
            onClose={() => setNetModalOpen(false)}
            title={editingIface ? `Edit Interface: ${editingIface}` : 'Create Network Interface'}
          >
            <form onSubmit={handleSaveNetwork} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <Input
                  label="Interface Name"
                  placeholder="vmbr1 / bond0 / vlan10"
                  value={netIface}
                  onChange={(e) => setNetIface(e.target.value)}
                  disabled={Boolean(editingIface)}
                  required
                />
                <Select
                  label="Type"
                  value={netType}
                  onChange={(e) => setNetType(e.target.value as 'bridge' | 'bond' | 'vlan')}
                  disabled={Boolean(editingIface)}
                >
                  <option value="bridge">Linux Bridge</option>
                  <option value="bond">Linux Bond</option>
                  <option value="vlan">Linux VLAN</option>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Input
                  label="IPv4/CIDR (optional)"
                  placeholder="192.0.2.50/24"
                  value={netCidr}
                  onChange={(e) => setNetCidr(e.target.value)}
                />
                <Input
                  label="Gateway (optional)"
                  placeholder="192.0.2.1"
                  value={netGateway}
                  onChange={(e) => setNetGateway(e.target.value)}
                />
              </div>
              {netType === 'bridge' && (
                <>
                  <Input
                    label="Bridge Ports (space-separated)"
                    placeholder="eno1"
                    value={netBridgePorts}
                    onChange={(e) => setNetBridgePorts(e.target.value)}
                  />
                  <Switch checked={netVlanAware} onChange={setNetVlanAware} label="VLAN aware" />
                </>
              )}
              {netType === 'bond' && (
                <div className="grid grid-cols-2 gap-3">
                  <Input
                    label="Slaves (space-separated)"
                    placeholder="eno1 eno2"
                    value={netSlaves}
                    onChange={(e) => setNetSlaves(e.target.value)}
                  />
                  <Select label="Bond Mode" value={netBondMode} onChange={(e) => setNetBondMode(e.target.value)}>
                    <option value="active-backup">active-backup</option>
                    <option value="balance-rr">balance-rr</option>
                    <option value="802.3ad">802.3ad (LACP)</option>
                    <option value="balance-tlb">balance-tlb</option>
                    <option value="balance-alb">balance-alb</option>
                  </Select>
                </div>
              )}
              {netType === 'vlan' && (
                <Input
                  label="VLAN Raw Device"
                  placeholder="eno1"
                  value={netVlanRawDev}
                  onChange={(e) => setNetVlanRawDev(e.target.value)}
                />
              )}
              <Input
                label="Comment"
                value={netComments}
                onChange={(e) => setNetComments(e.target.value)}
              />
              <Switch checked={netAutostart} onChange={setNetAutostart} label="Autostart on boot" />
              <div className="pt-2 flex justify-end gap-2">
                <Button variant="secondary" type="button" onClick={() => setNetModalOpen(false)}>
                  Cancel
                </Button>
                <Button variant="primary" type="submit" loading={netSaving}>
                  {editingIface ? 'Save Interface' : 'Create Interface'}
                </Button>
              </div>
            </form>
          </Modal>

          <ConfirmDialog
            open={Boolean(deleteIfaceTarget)}
            onClose={() => setDeleteIfaceTarget(null)}
            onConfirm={() => void handleDeleteNetwork()}
            title="Delete Network Interface"
            message={`Remove interface '${deleteIfaceTarget}' from pending network config?`}
            confirmLabel="Delete"
            loading={netSaving}
          />
        </div>
      )}

      {tab === 'disks' && (
        <div className="space-y-3">
          <div className="inline-flex flex-wrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 text-xs">
            {(
              [
                ['physical', 'Physical Disks'],
                ['lvm', 'LVM'],
                ['lvmthin', 'LVM-Thin'],
                ['zfs', 'ZFS Pools'],
                ['directory', 'Directory'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setDiskSubTab(id)}
                className={`rounded-md px-3 py-1.5 font-medium cursor-pointer transition-colors ${
                  diskSubTab === id
                    ? 'bg-[var(--accent)] text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {diskSubTab === 'physical' && (
            <Card padding="p-0" className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                    <tr>
                      <th className="px-4 py-3 font-medium">Device</th>
                      <th className="px-4 py-3 font-medium">Model</th>
                      <th className="px-4 py-3 font-medium">Type</th>
                      <th className="px-4 py-3 font-medium">Size</th>
                      <th className="px-4 py-3 font-medium">Health</th>
                      <th className="px-4 py-3 font-medium text-right">Diagnostics</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {disks.map((d) => (
                      <tr key={String(d.devpath)}>
                        <td className="px-4 py-2.5 font-mono-code text-[var(--text-primary)]">
                          {String(d.devpath)}
                        </td>
                        <td className="px-4 py-2.5 text-[var(--text-secondary)]">
                          {String(d.model || '—')}
                        </td>
                        <td className="px-4 py-2.5 uppercase">{String(d.type || '—')}</td>
                        <td className="px-4 py-2.5">{formatBytes(Number(d.size))}</td>
                        <td className="px-4 py-2.5">
                          <Badge tone={d.health === 'PASSED' || d.health === 'OK' ? 'success' : 'neutral'}>
                            {String(d.health || 'Unknown')}
                          </Badge>
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <Button size="sm" onClick={() => void openSmartModal(String(d.devpath))}>
                            <Activity className="h-3 w-3" /> SMART
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {diskSubTab === 'lvm' && (
            <Card padding="p-0" className="overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-3 font-medium">Volume Group</th>
                    <th className="px-4 py-3 font-medium">Size</th>
                    <th className="px-4 py-3 font-medium">Free</th>
                    <th className="px-4 py-3 font-medium">LV Count</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {lvmData.map((vg) => (
                    <tr key={String(vg.name)}>
                      <td className="px-4 py-2.5 font-mono-code font-semibold text-[var(--text-primary)]">
                        {String(vg.name)}
                      </td>
                      <td className="px-4 py-2.5">{formatBytes(Number(vg.size))}</td>
                      <td className="px-4 py-2.5">{formatBytes(Number(vg.free))}</td>
                      <td className="px-4 py-2.5">{String(vg.lvcount ?? '—')}</td>
                    </tr>
                  ))}
                  {lvmData.length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-[var(--text-muted)]">
                        No LVM volume groups found
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </Card>
          )}

          {diskSubTab === 'lvmthin' && (
            <Card padding="p-0" className="overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-3 font-medium">Thin Pool</th>
                    <th className="px-4 py-3 font-medium">Volume Group</th>
                    <th className="px-4 py-3 font-medium">Size</th>
                    <th className="px-4 py-3 font-medium">Used</th>
                    <th className="px-4 py-3 font-medium">Metadata Used</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {lvmThinData.map((tp) => (
                    <tr key={`${String(tp.vg)}-${String(tp.lv)}`}>
                      <td className="px-4 py-2.5 font-mono-code font-semibold text-[var(--text-primary)]">
                        {String(tp.lv)}
                      </td>
                      <td className="px-4 py-2.5 font-mono-code text-[var(--text-secondary)]">
                        {String(tp.vg)}
                      </td>
                      <td className="px-4 py-2.5">{formatBytes(Number(tp.lv_size))}</td>
                      <td className="px-4 py-2.5">{formatBytes(Number(tp.used))}</td>
                      <td className="px-4 py-2.5">{formatBytes(Number(tp.metadata_used))}</td>
                    </tr>
                  ))}
                  {lvmThinData.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-[var(--text-muted)]">
                        No LVM-Thin pools found
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </Card>
          )}

          {diskSubTab === 'zfs' && (
            <Card padding="p-0" className="overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-3 font-medium">Pool Name</th>
                    <th className="px-4 py-3 font-medium">Health</th>
                    <th className="px-4 py-3 font-medium">Size</th>
                    <th className="px-4 py-3 font-medium">Allocated</th>
                    <th className="px-4 py-3 font-medium">Free</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {zfsPools.map((z) => (
                    <tr key={String(z.name)}>
                      <td className="px-4 py-2.5 font-mono-code font-semibold text-[var(--text-primary)]">
                        {String(z.name)}
                      </td>
                      <td className="px-4 py-2.5">
                        <Badge tone={z.health === 'ONLINE' ? 'success' : 'danger'}>
                          {String(z.health || 'Unknown')}
                        </Badge>
                      </td>
                      <td className="px-4 py-2.5">{formatBytes(Number(z.size))}</td>
                      <td className="px-4 py-2.5">{formatBytes(Number(z.alloc))}</td>
                      <td className="px-4 py-2.5">{formatBytes(Number(z.free))}</td>
                    </tr>
                  ))}
                  {zfsPools.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-[var(--text-muted)]">
                        No ZFS pools found on this node
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </Card>
          )}

          {diskSubTab === 'directory' && (
            <Card padding="p-0" className="overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-3 font-medium">Path</th>
                    <th className="px-4 py-3 font-medium">Device</th>
                    <th className="px-4 py-3 font-medium">Filesystem</th>
                    <th className="px-4 py-3 font-medium">Options</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {dirStorages.map((d, i) => (
                    <tr key={i}>
                      <td className="px-4 py-2.5 font-mono-code text-[var(--text-primary)]">
                        {String(d.path)}
                      </td>
                      <td className="px-4 py-2.5 font-mono-code text-[var(--text-secondary)]">
                        {String(d.device || '—')}
                      </td>
                      <td className="px-4 py-2.5">{String(d.type || '—')}</td>
                      <td className="px-4 py-2.5 font-mono-code text-[var(--text-muted)]">
                        {String(d.options || '—')}
                      </td>
                    </tr>
                  ))}
                  {dirStorages.length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-[var(--text-muted)]">
                        No mounted directory storage units found
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </Card>
          )}

          <Modal
            open={Boolean(smartDisk)}
            onClose={() => setSmartDisk(null)}
            title={`SMART Diagnostics · ${smartDisk}`}
            maxWidth="max-w-2xl"
          >
            {smartLoading ? (
              <div className="py-10 text-center text-xs text-[var(--text-muted)]">
                Reading SMART telemetry...
              </div>
            ) : smartData ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <Badge
                    tone={
                      smartData.health === 'PASSED' || smartData.health === 'OK'
                        ? 'success'
                        : 'warning'
                    }
                  >
                    Health: {String(smartData.health || 'Unknown')}
                  </Badge>
                  {Boolean(smartData.type) && (
                    <Badge tone="neutral">Type: {String(smartData.type)}</Badge>
                  )}
                </div>

                {smartAttributes.length > 0 ? (
                  <div className="max-h-96 overflow-y-auto rounded-lg border border-[var(--border-subtle)]">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                        <tr>
                          <th className="px-3 py-2 font-medium">ID</th>
                          <th className="px-3 py-2 font-medium">Attribute</th>
                          <th className="px-3 py-2 font-medium">Value</th>
                          <th className="px-3 py-2 font-medium">Worst</th>
                          <th className="px-3 py-2 font-medium">Raw</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)] font-mono-code">
                        {smartAttributes.map((attr, idx) => (
                          <tr key={idx}>
                            <td className="px-3 py-1.5 text-[var(--text-muted)]">{String(attr.id)}</td>
                            <td className="px-3 py-1.5 text-[var(--text-primary)]">{String(attr.name)}</td>
                            <td className="px-3 py-1.5">{String(attr.value ?? '—')}</td>
                            <td className="px-3 py-1.5">{String(attr.worst ?? '—')}</td>
                            <td className="px-3 py-1.5 text-[var(--text-secondary)]">
                              {String(attr.raw ?? '—')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <pre className="max-h-96 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-black/50 p-3 text-[11px] font-mono-code text-zinc-200 whitespace-pre-wrap">
                    {String(smartData.text || 'No SMART text attributes reported')}
                  </pre>
                )}
              </div>
            ) : null}
          </Modal>
        </div>
      )}

      {tab === 'updates' && (
        <div className="space-y-3">
          {isAdmin && !activeCluster.hasPamAuth && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
              <span>
                Tip: Proxmox VE requires <code className="font-mono-code">root@pam</code> ticket
                auth (not an API token) for passwordless <code className="font-mono-code">pveupgrade</code>{' '}
                and node shells. Add optional PAM credentials in{' '}
                <Link to="/settings" className="underline font-semibold hover:text-white">
                  Settings → Edit Cluster
                </Link>{' '}
                to skip the terminal login prompt.
              </span>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-[var(--text-secondary)]">
              {updates.length > 0 ? (
                <span>
                  <strong className="text-[var(--text-primary)]">{updates.length}</strong> package
                  update{updates.length === 1 ? '' : 's'} available for <code className="font-mono-code">{node}</code>
                </span>
              ) : (
                <span>All packages on <code className="font-mono-code">{node}</code> are up to date</span>
              )}
            </div>
            {isAdmin && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  onClick={() =>
                    void pveMutate(activeCluster.id, 'POST', `/nodes/${encodeURIComponent(node)}/apt/update`, {})
                      .then((upid) => {
                        trackTask(activeCluster.id, node, upid, `APT Update (${node})`);
                        toast('APT package refresh queued', 'success');
                        setTimeout(() => void loadUpdates(), 3000);
                      })
                      .catch((err) => toast(err.message, 'error'))
                  }
                >
                  <RefreshCw className="h-3.5 w-3.5" /> Refresh APT Index
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => setUpgradeModalOpen(true)}
                >
                  <Download className="h-3.5 w-3.5" /> Upgrade{updates.length > 0 ? ` (${updates.length})` : ''}
                </Button>
              </div>
            )}
          </div>
          <Card padding="p-0" className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-3 font-medium">Package</th>
                    <th className="px-4 py-3 font-medium">Current</th>
                    <th className="px-4 py-3 font-medium">New Version</th>
                    <th className="px-4 py-3 font-medium">Description</th>
                    <th className="px-4 py-3 font-medium text-right">Changelog</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {updates.map((u) => {
                    const pkg = String(u.Package);
                    return (
                      <tr key={pkg} className="hover:bg-[var(--bg-hover)]/40">
                        <td className="px-4 py-2.5 font-mono-code font-medium text-[var(--text-primary)]">
                          {pkg}
                        </td>
                        <td className="px-4 py-2.5 font-mono-code text-[var(--text-muted)]">
                          {String(u.OldVersion || '—')}
                        </td>
                        <td className="px-4 py-2.5 font-mono-code text-emerald-400">
                          {String(u.Version)}
                        </td>
                        <td className="px-4 py-2.5 text-[var(--text-secondary)] max-w-md truncate">
                          {String(u.Title || u.Description || '—')}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <Button
                            size="sm"
                            onClick={() => {
                              setChangelogPkg(pkg);
                              setChangelogText('');
                              setChangelogLoading(true);
                              pveGet<string>(
                                activeCluster.id,
                                `/nodes/${encodeURIComponent(node)}/apt/changelog`,
                                { name: pkg }
                              )
                                .then((text) =>
                                  setChangelogText(
                                    typeof text === 'string' ? text : JSON.stringify(text, null, 2)
                                  )
                                )
                                .catch((err) =>
                                  setChangelogText(
                                    err instanceof Error ? err.message : 'Failed to load changelog'
                                  )
                                )
                                .finally(() => setChangelogLoading(false));
                            }}
                          >
                            <FileText className="h-3 w-3" /> Changelog
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                  {updates.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-[var(--text-muted)]">
                        System packages are up to date
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>

          <Modal
            open={upgradeModalOpen}
            onClose={handleUpgradeClose}
            title={`System Upgrade · ${node}`}
            subtitle="Managed Proxmox VE package upgrade"
            maxWidth="max-w-2xl"
          >
            <NodeUpgradePanel
              clusterId={activeCluster.id}
              node={node}
              expectedCount={updates.length}
              hasPamAuth={Boolean(activeCluster.hasPamAuth)}
              onComplete={handleUpgradeComplete}
              onRequestReboot={handleUpgradeRequestReboot}
              onClose={handleUpgradeClose}
            />
          </Modal>

          <Modal
            open={Boolean(changelogPkg)}
            onClose={() => setChangelogPkg(null)}
            title={`Changelog · ${changelogPkg}`}
            maxWidth="max-w-2xl"
          >
            {changelogLoading ? (
              <div className="py-10 text-center text-xs text-[var(--text-muted)]">
                Loading package changelog...
              </div>
            ) : (
              <pre className="max-h-[480px] overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-black/50 p-3 text-[11px] font-mono-code text-zinc-200 whitespace-pre-wrap">
                {changelogText || 'No changelog available'}
              </pre>
            )}
          </Modal>
        </div>
      )}

      {tab === 'dns' && (
        <Card className="space-y-2 text-xs">
          <div className="font-semibold text-sm mb-2">Node DNS Configuration</div>
          <div>Search Domain: <span className="font-mono-code">{String(dnsCfg.search || '—')}</span></div>
          <div>DNS 1: <span className="font-mono-code">{String(dnsCfg.dns1 || '—')}</span></div>
          <div>DNS 2: <span className="font-mono-code">{String(dnsCfg.dns2 || '—')}</span></div>
          <div>DNS 3: <span className="font-mono-code">{String(dnsCfg.dns3 || '—')}</span></div>
        </Card>
      )}

      {tab === 'syslog' && canOperate && (
        <Card padding="p-0" className="overflow-hidden">
          <pre className="max-h-[560px] overflow-y-auto bg-black/50 p-4 text-[11px] text-zinc-200 font-mono-code whitespace-pre-wrap">
            {syslog.map((l) => l.t).join('\n') || 'No syslog entries'}
          </pre>
        </Card>
      )}

      {tab === 'firewall' && (
        <FirewallPanel
          clusterId={activeCluster.id}
          basePath={`/nodes/${encodeURIComponent(node)}/firewall`}
          scope="node"
          title={`Node Firewall · ${node}`}
          canEdit={isAdmin}
        />
      )}

      {tab === 'tasks' && (
        <Card padding="p-0" className="overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
              <tr>
                <th className="px-4 py-2.5">Type</th>
                <th className="px-4 py-2.5">User</th>
                <th className="px-4 py-2.5">Started</th>
                <th className="px-4 py-2.5">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {tasks.map((t) => (
                <tr
                  key={String(t.upid)}
                  onClick={() => openTaskLog(node, String(t.upid))}
                  className="cursor-pointer hover:bg-[var(--bg-hover)]/50"
                >
                  <td className="px-4 py-2 font-medium">{String(t.type)} {t.id ? `(${t.id})` : ''}</td>
                  <td className="px-4 py-2 text-[var(--text-secondary)]">{String(t.user)}</td>
                  <td className="px-4 py-2 text-[var(--text-secondary)]">{formatDateTime(Number(t.starttime))}</td>
                  <td className="px-4 py-2">
                    <Badge tone={t.status === 'OK' ? 'success' : t.endtime ? 'danger' : 'info'}>
                      {String(t.status || 'Running')}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <ConfirmDialog
        open={Boolean(powerConfirm)}
        onClose={() => setPowerConfirm(null)}
        onConfirm={() => {
          if (!powerConfirm) return;
          void pveMutate(activeCluster.id, 'POST', `/nodes/${encodeURIComponent(node)}/status`, {
            command: powerConfirm,
          })
            .then(() => {
              toast(`Node ${powerConfirm} initiated`, 'info');
              setPowerConfirm(null);
            })
            .catch((err) => toast(err.message, 'error'));
        }}
        title={`${powerConfirm === 'reboot' ? 'Reboot' : 'Shutdown'} Node ${node}`}
        message={`Are you sure you want to ${powerConfirm} Proxmox node '${node}'?`}
        confirmLabel={powerConfirm === 'reboot' ? 'Reboot' : 'Shutdown'}
      />
    </div>
  );
}
