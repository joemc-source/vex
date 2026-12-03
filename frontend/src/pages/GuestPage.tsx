import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Archive,
  ArrowRightLeft,
  Box,
  Camera,
  Copy,
  Cpu,
  Disc,
  Globe,
  HardDrive,
  Lock,
  Monitor,
  Play,
  Plus,
  Power,
  RotateCcw,
  Save,
  Send,
  Square,
  Terminal,
  Trash2,
  Unlock,
} from 'lucide-react';
import { useCluster } from '../contexts/ClusterContext';
import { useAuth } from '../contexts/AuthContext';
import { useTaskTracker } from '../contexts/TaskTrackerContext';
import { pveGet, pveMutate } from '../lib/api';
import { formatBytes, formatDateTime, formatPct, formatUptime } from '../lib/format';
import type { PveSnapshot } from '../types';
import { RrdCharts } from '../components/charts/RrdCharts';
import { NoVncConsole } from '../components/console/NoVncConsole';
import { XtermConsole } from '../components/console/XtermConsole';
import { FirewallPanel } from '../components/firewall/FirewallPanel';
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

interface GuestBackupItem {
  volid: string;
  storage: string;
  size?: number;
  ctime?: number;
  notes?: string;
  protected?: number;
  format?: string;
}

export function GuestPage() {
  const { node = '', type = 'qemu', vmid = '' } = useParams<{
    node: string;
    type: 'qemu' | 'lxc';
    vmid: string;
  }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { activeCluster, resources, refreshResources } = useCluster();
  const { user } = useAuth();
  const { trackTask, openTaskLog } = useTaskTracker();
  const { toast } = useToast();

  const guestType: 'qemu' | 'lxc' = type === 'lxc' ? 'lxc' : 'qemu';
  const vmidNum = Number(vmid);
  const urlTab = searchParams.get('tab');

  const [tab, setTab] = useState(urlTab || 'summary');
  const [consoleMode, setConsoleMode] = useState<'novnc' | 'term'>('novnc');
  const [status, setStatus] = useState<Record<string, unknown>>({});
  const [config, setConfig] = useState<Record<string, unknown>>({});
  const [snapshots, setSnapshots] = useState<PveSnapshot[]>([]);
  const [guestBackups, setGuestBackups] = useState<GuestBackupItem[]>([]);
  const [backupsLoading, setBackupsLoading] = useState(false);
  const [tasks, setTasks] = useState<Array<Record<string, unknown>>>([]);
  const [notes, setNotes] = useState('');
  const [tags, setTags] = useState('');

  // Live IPs & Guest Agent Info
  const [liveIps, setLiveIps] = useState<string[]>([]);
  const [guestOsName, setGuestOsName] = useState<string | null>(null);

  // Available ISOs on this node
  const [nodeIsos, setNodeIsos] = useState<string[]>([]);

  // Existing modals
  const [snapModalOpen, setSnapModalOpen] = useState(false);
  const [snapName, setSnapName] = useState('');
  const [snapDesc, setSnapDesc] = useState('');

  const [resizeTarget, setResizeTarget] = useState<string | null>(null);
  const [resizeAmount, setResizeAmount] = useState('+10G');

  const [cloneOpen, setCloneOpen] = useState(false);
  const [cloneNewId, setCloneNewId] = useState('');
  const [cloneName, setCloneName] = useState('');

  const [backupOpen, setBackupOpen] = useState(false);
  const [backupStorage, setBackupStorage] = useState('local');
  const [backupMode, setBackupMode] = useState('snapshot');

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [templateConfirmOpen, setTemplateConfirmOpen] = useState(false);

  const [computeOpen, setComputeOpen] = useState(false);
  const [computeCores, setComputeCores] = useState('2');
  const [computeSockets, setComputeSockets] = useState('1');
  const [computeMemory, setComputeMemory] = useState('2048');
  const [computeSwap, setComputeSwap] = useState('512');

  // Migrate modal
  const [migrateOpen, setMigrateOpen] = useState(false);
  const [migrateTarget, setMigrateTarget] = useState('');
  const [migrateOnline, setMigrateOnline] = useState(true);
  const [migrateBusy, setMigrateBusy] = useState(false);

  // Hardware / Resource CRUD modals
  const [addHwOpen, setAddHwOpen] = useState(false);
  const [addHwType, setAddHwType] = useState<'disk' | 'net' | 'cdrom' | 'mp'>('disk');
  const [hwBus, setHwBus] = useState('scsi');
  const [hwStorage, setHwStorage] = useState('local-lvm');
  const [hwSizeGb, setHwSizeGb] = useState('20');
  const [hwMountPath, setHwMountPath] = useState('/mnt/data');
  const [hwBridge, setHwBridge] = useState('vmbr0');
  const [hwNicModel, setHwNicModel] = useState('virtio');
  const [hwNicName, setHwNicName] = useState('eth1');
  const [hwNicIp, setHwNicIp] = useState('dhcp');
  const [hwVlanTag, setHwVlanTag] = useState('');
  const [hwFirewall, setHwFirewall] = useState(true);
  const [hwIso, setHwIso] = useState('none');
  const [hwSaving, setHwSaving] = useState(false);

  const [isoTargetKey, setIsoTargetKey] = useState<string | null>(null);
  const [isoSelected, setIsoSelected] = useState('none');

  const [moveTargetKey, setMoveTargetKey] = useState<string | null>(null);
  const [moveStorage, setMoveStorage] = useState('local-lvm');
  const [moveDeleteSource, setMoveDeleteSource] = useState(true);

  const [detachKey, setDetachKey] = useState<string | null>(null);

  // Backup restore / delete modals
  const [restoreTarget, setRestoreTarget] = useState<GuestBackupItem | null>(null);
  const [restoreStorage, setRestoreStorage] = useState('local-lvm');
  const [restoreForce, setRestoreForce] = useState(true);
  const [deleteBackupTarget, setDeleteBackupTarget] = useState<GuestBackupItem | null>(null);

  const [optName, setOptName] = useState('');
  const [optOnboot, setOptOnboot] = useState(false);
  const [optProtection, setOptProtection] = useState(false);
  const [optOsType, setOptOsType] = useState('');
  const [optAgent, setOptAgent] = useState(false);
  const [optFeatures, setOptFeatures] = useState('');

  const [ciUser, setCiUser] = useState('');
  const [ciPassword, setCiPassword] = useState('');
  const [ciIp0, setCiIp0] = useState('');
  const [ciNameserver, setCiNameserver] = useState('');
  const [ciSearch, setCiSearch] = useState('');
  const [ciSshKeys, setCiSshKeys] = useState('');
  const [lxcNet0, setLxcNet0] = useState('');

  const base = `/nodes/${encodeURIComponent(node)}/${guestType}/${vmidNum}`;
  const targetKey = `${activeCluster?.id ?? ''}:${node}:${guestType}:${vmidNum}`;
  const targetKeyRef = useRef(targetKey);
  targetKeyRef.current = targetKey;

  const otherNodes = useMemo(
    () =>
      resources
        .filter((r) => r.type === 'node' && r.node && r.node !== node && r.status === 'online')
        .map((r) => r.node!),
    [resources, node]
  );

  const nodeStorages = useMemo(
    () => resources.filter((r) => r.type === 'storage' && r.node === node && r.storage),
    [resources, node]
  );

  const diskStorages = useMemo(() => {
    const contentKey = guestType === 'qemu' ? 'images' : 'rootdir';
    return nodeStorages
      .filter((s) =>
        (s.content || '')
          .split(',')
          .map((c) => c.trim())
          .includes(contentKey)
      )
      .map((s) => s.storage!);
  }, [nodeStorages, guestType]);

  const backupStorages = useMemo(
    () =>
      nodeStorages
        .filter((s) =>
          (s.content || '')
            .split(',')
            .map((c) => c.trim())
            .includes('backup')
        )
        .map((s) => s.storage!),
    [nodeStorages]
  );

  const isoStorages = useMemo(
    () =>
      nodeStorages
        .filter((s) =>
          (s.content || '')
            .split(',')
            .map((c) => c.trim())
            .includes('iso')
        )
        .map((s) => s.storage!),
    [nodeStorages]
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

  // Reset stale guest state whenever route params or cluster change
  useEffect(() => {
    setStatus({});
    setConfig({});
    setSnapshots([]);
    setGuestBackups([]);
    setTasks([]);
    setLiveIps([]);
    setGuestOsName(null);
    setNotes('');
    setTags('');
    setOptName('');
    setOptOnboot(false);
    setOptProtection(false);
    setOptOsType('');
    setOptAgent(false);
    setOptFeatures('');
    setCiUser('');
    setCiPassword('');
    setCiIp0('');
    setCiNameserver('');
    setCiSearch('');
    setCiSshKeys('');
    setLxcNet0('');
  }, [activeCluster?.id, node, guestType, vmidNum]);

  useEffect(() => {
    setTab(urlTab || 'summary');
  }, [urlTab, node, guestType, vmidNum]);

  const loadStatus = useCallback(async () => {
    if (!activeCluster || !node || !vmidNum) return;
    const reqKey = `${activeCluster.id}:${node}:${guestType}:${vmidNum}`;
    try {
      const s = await pveGet<Record<string, unknown>>(activeCluster.id, `${base}/status/current`);
      if (targetKeyRef.current !== reqKey) return;
      setStatus(s || {});
    } catch {
      // ignore
    }
  }, [activeCluster, base, guestType, node, vmidNum]);

  const loadConfig = useCallback(async () => {
    if (!activeCluster || !node || !vmidNum) return;
    const reqKey = `${activeCluster.id}:${node}:${guestType}:${vmidNum}`;
    try {
      const c = await pveGet<Record<string, unknown>>(activeCluster.id, `${base}/config`);
      if (targetKeyRef.current !== reqKey) return;
      setConfig(c || {});
      setNotes(String(c?.description || ''));
      setTags(String(c?.tags || ''));
      setOptName(String(c?.name || c?.hostname || ''));
      setOptOnboot(Boolean(c?.onboot));
      setOptProtection(Boolean(c?.protection));
      setOptOsType(String(c?.ostype || ''));
      setOptAgent(String(c?.agent || '').startsWith('1'));
      setOptFeatures(String(c?.features || ''));
      setCiUser(String(c?.ciuser || ''));
      setCiIp0(String(c?.ipconfig0 || ''));
      setCiNameserver(String(c?.nameserver || ''));
      setCiSearch(String(c?.searchdomain || ''));
      let sshKeys = '';
      if (c?.sshkeys) {
        try {
          sshKeys = decodeURIComponent(String(c.sshkeys));
        } catch {
          sshKeys = String(c.sshkeys);
        }
      }
      setCiSshKeys(sshKeys);
      setLxcNet0(String(c?.net0 || ''));
    } catch {
      // ignore
    }
  }, [activeCluster, base, guestType, node, vmidNum]);

  const loadSnapshots = useCallback(async () => {
    if (!activeCluster || !node || !vmidNum) return;
    const reqKey = `${activeCluster.id}:${node}:${guestType}:${vmidNum}`;
    try {
      const d = await pveGet<PveSnapshot[]>(activeCluster.id, `${base}/snapshot`);
      if (targetKeyRef.current !== reqKey) return;
      setSnapshots(Array.isArray(d) ? d : []);
    } catch {
      if (targetKeyRef.current === reqKey) setSnapshots([]);
    }
  }, [activeCluster, base, guestType, node, vmidNum]);

  const loadGuestBackups = useCallback(async () => {
    if (!activeCluster || !node || !vmidNum) return;
    const reqKey = `${activeCluster.id}:${node}:${guestType}:${vmidNum}`;
    const storages = backupStorages.length > 0 ? backupStorages : ['local'];
    setBackupsLoading(true);
    try {
      const lists = await Promise.all(
        storages.map(async (st) => {
          try {
            const items = await pveGet<Array<Record<string, unknown>>>(
              activeCluster.id,
              `/nodes/${encodeURIComponent(node)}/storage/${encodeURIComponent(st)}/content`,
              { content: 'backup', vmid: vmidNum }
            );
            return (Array.isArray(items) ? items : []).map((it) => ({
              volid: String(it.volid),
              storage: st,
              size: it.size !== undefined ? Number(it.size) : undefined,
              ctime: it.ctime !== undefined ? Number(it.ctime) : undefined,
              notes: it.notes ? String(it.notes) : undefined,
              protected: it.protected ? Number(it.protected) : 0,
              format: it.format ? String(it.format) : undefined,
            }));
          } catch {
            return [] as GuestBackupItem[];
          }
        })
      );
      if (targetKeyRef.current !== reqKey) return;
      const merged = lists.flat().sort((a, b) => (b.ctime ?? 0) - (a.ctime ?? 0));
      setGuestBackups(merged);
    } finally {
      if (targetKeyRef.current === reqKey) setBackupsLoading(false);
    }
  }, [activeCluster, backupStorages, guestType, node, vmidNum]);

  const loadNodeIsos = useCallback(async () => {
    if (!activeCluster || !node) return;
    const storages = isoStorages.length > 0 ? isoStorages : ['local'];
    const lists = await Promise.all(
      storages.map(async (st) => {
        try {
          const items = await pveGet<Array<{ volid?: string }>>(
            activeCluster.id,
            `/nodes/${encodeURIComponent(node)}/storage/${encodeURIComponent(st)}/content`,
            { content: 'iso' }
          );
          return (Array.isArray(items) ? items : [])
            .map((i) => i.volid || '')
            .filter(Boolean);
        } catch {
          return [] as string[];
        }
      })
    );
    setNodeIsos(lists.flat().sort());
  }, [activeCluster, isoStorages, node]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  useEffect(() => {
    void loadStatus();
    const timer = setInterval(() => {
      if (document.hidden) return;
      void loadStatus();
    }, 4000);
    return () => clearInterval(timer);
  }, [loadStatus]);

  const isRunning = status.status === 'running';

  // Fetch live IP addresses & Guest Agent OS info when running
  useEffect(() => {
    if (!activeCluster || !node || !vmidNum || !isRunning) {
      setLiveIps([]);
      setGuestOsName(null);
      return;
    }
    let cancelled = false;
    const reqKey = `${activeCluster.id}:${node}:${guestType}:${vmidNum}`;

    const fetchGuestInfo = async () => {
      if (guestType === 'qemu') {
        const [netRes, osRes] = await Promise.all([
          pveGet<{
            result?: Array<{
              name?: string;
              'ip-addresses'?: Array<{ 'ip-address'?: string; 'ip-address-type'?: string }>;
            }>;
          }>(activeCluster.id, `${base}/agent/network-get-interfaces`).catch(() => null),
          pveGet<{ result?: { 'pretty-name'?: string; name?: string } }>(
            activeCluster.id,
            `${base}/agent/get-osinfo`
          ).catch(() => null),
        ]);
        if (cancelled || targetKeyRef.current !== reqKey) return;

        const ips: string[] = [];
        for (const iface of netRes?.result ?? []) {
          if (iface.name === 'lo') continue;
          for (const addr of iface['ip-addresses'] ?? []) {
            const ip = addr['ip-address'];
            if (ip && !ip.startsWith('127.') && ip !== '::1' && !ip.startsWith('fe80:')) {
              ips.push(ip);
            }
          }
        }
        setLiveIps(Array.from(new Set(ips)));
        const prettyOs = osRes?.result?.['pretty-name'] || osRes?.result?.name || null;
        setGuestOsName(prettyOs);
      } else {
        const ifaces = await pveGet<
          Array<{ name?: string; inet?: string; inet6?: string }>
        >(activeCluster.id, `${base}/interfaces`).catch(() => []);
        if (cancelled || targetKeyRef.current !== reqKey) return;
        const ips: string[] = [];
        for (const iface of Array.isArray(ifaces) ? ifaces : []) {
          if (iface.name === 'lo') continue;
          if (iface.inet) {
            const v4 = iface.inet.split('/')[0];
            if (v4 && !v4.startsWith('127.')) ips.push(v4);
          }
          if (iface.inet6) {
            const v6 = iface.inet6.split('/')[0];
            if (v6 && v6 !== '::1' && !v6.startsWith('fe80:')) ips.push(v6);
          }
        }
        setLiveIps(Array.from(new Set(ips)));
        setGuestOsName(null);
      }
    };

    void fetchGuestInfo();
    return () => {
      cancelled = true;
    };
  }, [activeCluster, base, guestType, isRunning, node, vmidNum]);

  useEffect(() => {
    if (!activeCluster || !node || !vmidNum) return;
    let cancelled = false;
    if (tab === 'snapshots') {
      void loadSnapshots();
    } else if (tab === 'backups') {
      void loadGuestBackups();
    } else if (tab === 'tasks') {
      pveGet<Array<Record<string, unknown>>>(activeCluster.id, `/nodes/${encodeURIComponent(node)}/tasks`, {
        vmid: vmidNum,
        limit: 40,
      })
        .then((d) => {
          if (!cancelled) setTasks(Array.isArray(d) ? d : []);
        })
        .catch(() => {
          if (!cancelled) setTasks([]);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [activeCluster, base, loadGuestBackups, loadSnapshots, node, tab, vmidNum]);

  useEffect(() => {
    if (backupOpen && backupStorages.length > 0 && !backupStorages.includes(backupStorage)) {
      setBackupStorage(backupStorages[0]);
    }
  }, [backupOpen, backupStorages, backupStorage]);

  if (!activeCluster) return null;

  const isAdmin = user?.role === 'admin';
  const canOperate = isAdmin || user?.role === 'operator';
  const displayName = String(status.name || config.name || config.hostname || `${guestType}-${vmid}`);

  const sendPower = async (action: 'start' | 'shutdown' | 'reboot' | 'stop' | 'suspend' | 'resume') => {
    try {
      const upid = await pveMutate(activeCluster.id, 'POST', `${base}/status/${action}`, {});
      trackTask(activeCluster.id, node, upid, `${action.toUpperCase()} ${displayName}`);
      toast(`${action.toUpperCase()} sent to ${displayName}`, 'success');
      setTimeout(() => {
        void loadStatus();
        void refreshResources();
      }, 700);
    } catch (err) {
      toast(err instanceof Error ? err.message : `Failed to ${action}`, 'error');
    }
  };

  const hardwareEntries = Object.entries(config).filter(([k]) =>
    /^(scsi|virtio|ide|sata|efidisk|tpmstate|rootfs|mp|net|hostpci|usb|unused|cores|sockets|memory|swap|vga|boot|bios|machine|ostype)\d*$/.test(
      k
    )
  );

  const diskKeys = Object.entries(config).filter(
    ([k]) =>
      /^(scsi|virtio|ide|sata|rootfs|mp)\d*$/.test(k) && !String(config[k]).includes('media=cdrom')
  );

  const findNextFreeKey = (prefix: string, maxIndex = 16): string => {
    for (let i = 0; i < maxIndex; i++) {
      const candidate = `${prefix}${i}`;
      if (!(candidate in config)) return candidate;
    }
    return `${prefix}${maxIndex}`;
  };

  const openAddHardware = () => {
    setAddHwType(guestType === 'qemu' ? 'disk' : 'mp');
    setHwBus('scsi');
    setHwStorage(diskStorages[0] || 'local-lvm');
    setHwSizeGb('20');
    setHwMountPath('/mnt/data');
    setHwBridge('vmbr0');
    setHwNicModel('virtio');
    setHwNicName(`eth${Object.keys(config).filter((k) => /^net\d+$/.test(k)).length}`);
    setHwNicIp('dhcp');
    setHwVlanTag('');
    setHwFirewall(true);
    setHwIso('none');
    if (guestType === 'qemu') {
      void loadNodeIsos();
    }
    setAddHwOpen(true);
  };

  const handleAddHardware = async (e: React.FormEvent) => {
    e.preventDefault();
    setHwSaving(true);
    try {
      const payload: Record<string, unknown> = {};
      if (guestType === 'qemu') {
        if (addHwType === 'disk') {
          const key = findNextFreeKey(hwBus);
          payload[key] = `${hwStorage}:${Number(hwSizeGb)}`;
        } else if (addHwType === 'net') {
          const key = findNextFreeKey('net');
          const parts = [`${hwNicModel},bridge=${hwBridge.trim()}`];
          if (hwVlanTag.trim()) parts.push(`tag=${hwVlanTag.trim()}`);
          if (hwFirewall) parts.push('firewall=1');
          payload[key] = parts.join(',');
        } else if (addHwType === 'cdrom') {
          const key = 'ide2' in config ? findNextFreeKey('ide', 4) : 'ide2';
          payload[key] = `${hwIso || 'none'},media=cdrom`;
        }
      } else {
        if (addHwType === 'mp') {
          const key = findNextFreeKey('mp');
          payload[key] = `${hwStorage}:${Number(hwSizeGb)},mp=${hwMountPath.trim()}`;
        } else if (addHwType === 'net') {
          const key = findNextFreeKey('net');
          const parts = [
            `name=${hwNicName.trim() || 'eth1'}`,
            `bridge=${hwBridge.trim()}`,
            `ip=${hwNicIp.trim() || 'dhcp'}`,
          ];
          if (hwVlanTag.trim()) parts.push(`tag=${hwVlanTag.trim()}`);
          if (hwFirewall) parts.push('firewall=1');
          payload[key] = parts.join(',');
        }
      }
      await pveMutate(activeCluster.id, 'PUT', `${base}/config`, payload);
      toast('Hardware / resource added', 'success');
      setAddHwOpen(false);
      void loadConfig();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to add hardware', 'error');
    } finally {
      setHwSaving(false);
    }
  };

  const handleSaveIso = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isoTargetKey) return;
    setHwSaving(true);
    try {
      await pveMutate(activeCluster.id, 'PUT', `${base}/config`, {
        [isoTargetKey]: `${isoSelected || 'none'},media=cdrom`,
      });
      toast(isoSelected === 'none' ? 'ISO ejected' : 'ISO mounted', 'success');
      setIsoTargetKey(null);
      void loadConfig();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to update CD/DVD media', 'error');
    } finally {
      setHwSaving(false);
    }
  };

  const handleMoveDisk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!moveTargetKey) return;
    setHwSaving(true);
    try {
      const endpoint = guestType === 'qemu' ? `${base}/move_disk` : `${base}/move_volume`;
      const payload =
        guestType === 'qemu'
          ? { disk: moveTargetKey, storage: moveStorage, delete: moveDeleteSource ? 1 : 0 }
          : { volume: moveTargetKey, storage: moveStorage, delete: moveDeleteSource ? 1 : 0 };
      const upid = await pveMutate(activeCluster.id, 'POST', endpoint, payload);
      trackTask(activeCluster.id, node, upid, `Move ${moveTargetKey} → ${moveStorage}`);
      toast(`Moving ${moveTargetKey} to ${moveStorage}`, 'success');
      setMoveTargetKey(null);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to move disk', 'error');
    } finally {
      setHwSaving(false);
    }
  };

  const handleDetachHardware = async () => {
    if (!detachKey) return;
    setHwSaving(true);
    try {
      await pveMutate(activeCluster.id, 'PUT', `${base}/config`, { delete: detachKey });
      toast(`Detached ${detachKey}`, 'success');
      setDetachKey(null);
      void loadConfig();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to detach device', 'error');
    } finally {
      setHwSaving(false);
    }
  };

  const handleMigrate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!migrateTarget) return;
    setMigrateBusy(true);
    try {
      const payload: Record<string, unknown> = { target: migrateTarget };
      if (guestType === 'qemu') {
        payload.online = migrateOnline ? 1 : 0;
      } else if (isRunning) {
        payload.restart = 1;
      }
      const upid = await pveMutate(activeCluster.id, 'POST', `${base}/migrate`, payload);
      trackTask(activeCluster.id, node, upid, `Migrate ${displayName} → ${migrateTarget}`);
      toast(`Migration of ${displayName} to ${migrateTarget} queued`, 'success');
      setMigrateOpen(false);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Migration failed', 'error');
    } finally {
      setMigrateBusy(false);
    }
  };

  const handleRestoreBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restoreTarget) return;
    setHwSaving(true);
    try {
      const payload: Record<string, unknown> = {
        vmid: vmidNum,
        storage: restoreStorage,
        force: restoreForce ? 1 : 0,
      };
      if (guestType === 'qemu') {
        payload.archive = restoreTarget.volid;
      } else {
        payload.ostemplate = restoreTarget.volid;
        payload.restore = 1;
      }
      const upid = await pveMutate(
        activeCluster.id,
        'POST',
        `/nodes/${encodeURIComponent(node)}/${guestType}`,
        payload
      );
      trackTask(activeCluster.id, node, upid, `Restore ${displayName} from backup`);
      toast(`Restore queued for #${vmidNum}`, 'success');
      setRestoreTarget(null);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Restore failed', 'error');
    } finally {
      setHwSaving(false);
    }
  };

  const handleToggleProtectBackup = async (bk: GuestBackupItem) => {
    try {
      const nextProtected = bk.protected ? 0 : 1;
      await pveMutate(
        activeCluster.id,
        'PUT',
        `/nodes/${encodeURIComponent(node)}/storage/${encodeURIComponent(bk.storage)}/content/${encodeURIComponent(bk.volid)}`,
        { protected: nextProtected }
      );
      toast(nextProtected ? 'Backup protected' : 'Backup protection removed', 'success');
      void loadGuestBackups();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to update backup protection', 'error');
    }
  };

  const handleDeleteBackup = async () => {
    if (!deleteBackupTarget) return;
    setHwSaving(true);
    try {
      await pveMutate(
        activeCluster.id,
        'DELETE',
        `/nodes/${encodeURIComponent(node)}/storage/${encodeURIComponent(deleteBackupTarget.storage)}/content/${encodeURIComponent(deleteBackupTarget.volid)}`
      );
      toast('Backup deleted', 'success');
      setDeleteBackupTarget(null);
      void loadGuestBackups();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to delete backup', 'error');
    } finally {
      setHwSaving(false);
    }
  };

  const cpuPct = (Number(status.cpu) || 0) * 100;
  const maxMem = Number(status.maxmem) || 1;
  const memPct = ((Number(status.mem) || 0) / maxMem) * 100;

  const guestTabs = [
    { id: 'summary', label: 'Summary' },
    ...(canOperate ? [{ id: 'console', label: 'Console' }] : []),
    { id: 'hardware', label: guestType === 'qemu' ? 'Hardware' : 'Resources' },
    { id: 'cloudinit', label: guestType === 'qemu' ? 'Cloud-Init' : 'Network' },
    { id: 'options', label: 'Options' },
    { id: 'snapshots', label: 'Snapshots' },
    { id: 'backups', label: 'Backups' },
    { id: 'firewall', label: 'Firewall' },
    { id: 'tasks', label: 'Tasks' },
  ];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
            {guestType === 'qemu' ? (
              <Cpu className="h-5 w-5 text-[var(--accent)]" />
            ) : (
              <Box className="h-5 w-5 text-emerald-400" />
            )}
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold text-[var(--text-primary)]">{displayName}</h1>
              <Badge tone="neutral">#{vmid}</Badge>
              <Badge tone={guestType === 'qemu' ? 'accent' : 'success'}>
                {guestType === 'qemu' ? 'QEMU VM' : 'LXC'}
              </Badge>
              <div className="inline-flex items-center gap-1.5 text-xs">
                <StatusDot status={String(status.status || 'stopped')} />
                <span className="capitalize">{String(status.status || 'stopped')}</span>
              </div>
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              Node: {node} · Uptime: {formatUptime(Number(status.uptime))}
              {guestOsName ? ` · ${guestOsName}` : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {canOperate && !isRunning && (
            <Button size="sm" variant="primary" onClick={() => void sendPower('start')}>
              <Play className="h-3.5 w-3.5" /> Start
            </Button>
          )}
          {canOperate && isRunning && (
            <>
              <Button size="sm" onClick={() => void sendPower('shutdown')}>
                <Power className="h-3.5 w-3.5" /> Shutdown
              </Button>
              <Button size="sm" onClick={() => void sendPower('reboot')}>
                <RotateCcw className="h-3.5 w-3.5" /> Reboot
              </Button>
              <Button size="sm" variant="danger" onClick={() => void sendPower('stop')}>
                <Square className="h-3.5 w-3.5" /> Stop
              </Button>
            </>
          )}
          {canOperate && (
            <Button size="sm" onClick={() => handleTabChange('console')}>
              <Terminal className="h-3.5 w-3.5" /> Console
            </Button>
          )}
          {canOperate && (
            <Button size="sm" onClick={() => setBackupOpen(true)}>
              <HardDrive className="h-3.5 w-3.5" /> Backup
            </Button>
          )}
          {isAdmin && (
            <>
              {otherNodes.length > 0 && (
                <Button
                  size="sm"
                  onClick={() => {
                    setMigrateTarget(otherNodes[0]);
                    setMigrateOnline(isRunning);
                    setMigrateOpen(true);
                  }}
                >
                  <Send className="h-3.5 w-3.5" /> Migrate
                </Button>
              )}
              <Button
                size="sm"
                onClick={() => {
                  pveGet<number>(activeCluster.id, '/cluster/nextid')
                    .then((id) => setCloneNewId(String(id)))
                    .catch(() => {});
                  setCloneName(`${displayName}-clone`);
                  setCloneOpen(true);
                }}
              >
                <Copy className="h-3.5 w-3.5" /> Clone
              </Button>
              <Button size="sm" variant="danger" onClick={() => setDeleteOpen(true)}>
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </>
          )}
        </div>
      </div>

      <Tabs active={tab} onChange={handleTabChange} tabs={guestTabs} />

      {tab === 'summary' && (
        <div className="space-y-5">
          {/* Live IP Addresses & Guest Agent Strip */}
          {isRunning && (liveIps.length > 0 || guestOsName) && (
            <Card padding="p-3.5" className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Globe className="h-4 w-4 text-sky-400 shrink-0" />
                <span className="font-medium text-[var(--text-secondary)]">Live IP Addresses:</span>
                {liveIps.length > 0 ? (
                  liveIps.map((ip) => (
                    <button
                      key={ip}
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(ip);
                        toast(`Copied ${ip}`, 'success');
                      }}
                      title="Click to copy IP"
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono-code text-xs text-[var(--text-primary)] hover:border-[var(--accent)] cursor-pointer"
                    >
                      {ip}
                      <Copy className="h-2.5 w-2.5 text-[var(--text-muted)]" />
                    </button>
                  ))
                ) : (
                  <span className="text-[var(--text-muted)]">No non-loopback IP reported</span>
                )}
              </div>
              {guestOsName && <Badge tone="info">{guestOsName}</Badge>}
            </Card>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Card>
              <GaugeRing
                value={cpuPct}
                label="CPU Usage"
                sublabel={`${formatPct(Number(status.cpu))} of ${String(status.cpus || config.cores || 1)} vCPU`}
              />
            </Card>
            <Card>
              <GaugeRing
                value={memPct}
                label="Memory"
                sublabel={`${formatBytes(Number(status.mem))} / ${formatBytes(Number(status.maxmem))}`}
              />
            </Card>
            <Card className="space-y-2">
              <div className="text-xs font-medium text-[var(--text-secondary)]">Tags & Notes</div>
              <div className="flex gap-2">
                <input
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                  placeholder="tags;comma;or;semicolon"
                  className="h-8 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] px-2.5 text-xs text-[var(--text-primary)]"
                />
                {isAdmin && (
                  <Button
                    size="sm"
                    onClick={() =>
                      void pveMutate(activeCluster.id, 'PUT', `${base}/config`, {
                        tags,
                        description: notes,
                      })
                        .then(() => {
                          toast('Metadata saved', 'success');
                          void loadConfig();
                        })
                        .catch((err) => toast(err.message, 'error'))
                    }
                  >
                    <Save className="h-3.5 w-3.5" /> Save
                  </Button>
                )}
              </div>
              <textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={2}
                placeholder="Notes..."
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-2 text-xs text-[var(--text-primary)]"
              />
            </Card>
          </div>

          <RrdCharts clusterId={activeCluster.id} apiPath={`${base}/rrddata`} />
        </div>
      )}

      {tab === 'console' && canOperate && (
        <div className="space-y-3">
          <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setConsoleMode('novnc')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 cursor-pointer ${
                consoleMode === 'novnc' ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-secondary)]'
              }`}
            >
              <Monitor className="h-3.5 w-3.5" /> noVNC Graphical
            </button>
            <button
              type="button"
              onClick={() => setConsoleMode('term')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 cursor-pointer ${
                consoleMode === 'term' ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-secondary)]'
              }`}
            >
              <Terminal className="h-3.5 w-3.5" /> xterm.js Serial / Shell
            </button>
          </div>

          {consoleMode === 'novnc' ? (
            <NoVncConsole clusterId={activeCluster.id} node={node} guestType={guestType} vmid={vmidNum} />
          ) : (
            <XtermConsole clusterId={activeCluster.id} node={node} guestType={guestType} vmid={vmidNum} />
          )}
        </div>
      )}

      {tab === 'hardware' && (
        <div className="space-y-4">
          <Card padding="p-0" className="overflow-hidden">
            <div className="border-b border-[var(--border-subtle)] px-4 py-3 flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold">
                {guestType === 'qemu' ? 'Hardware Configuration' : 'Container Resources'}
              </span>
              {isAdmin && (
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="primary" onClick={openAddHardware}>
                    <Plus className="h-3.5 w-3.5" /> Add {guestType === 'qemu' ? 'Hardware' : 'Resource'}
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => {
                      setComputeCores(String(config.cores || '2'));
                      setComputeSockets(String(config.sockets || '1'));
                      setComputeMemory(String(config.memory || '2048'));
                      setComputeSwap(String(config.swap || '512'));
                      setComputeOpen(true);
                    }}
                  >
                    Edit Compute
                  </Button>
                </div>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {hardwareEntries.map(([k, v]) => {
                    const strVal = String(v);
                    const isDisk = diskKeys.some(([dk]) => dk === k);
                    const isCdrom = strVal.includes('media=cdrom');
                    const isDetachable =
                      /^(scsi|virtio|ide|sata|mp|net|unused)\d+$/.test(k) && k !== 'rootfs';
                    return (
                      <tr key={k} className="hover:bg-[var(--bg-hover)]/40">
                        <td className="px-4 py-2.5 font-mono-code font-semibold w-36 text-[var(--text-primary)]">
                          {k}
                        </td>
                        <td className="px-4 py-2.5 font-mono-code text-[var(--text-secondary)] break-all">
                          {strVal}
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          {isAdmin && (
                            <div className="inline-flex items-center gap-1">
                              {isCdrom && (
                                <>
                                  <Button
                                    size="sm"
                                    onClick={() => {
                                      const currentMedia = strVal.split(',')[0] || 'none';
                                      setIsoTargetKey(k);
                                      setIsoSelected(currentMedia);
                                      void loadNodeIsos();
                                    }}
                                  >
                                    <Disc className="h-3 w-3" /> ISO
                                  </Button>
                                  {!strVal.startsWith('none') && (
                                    <Button
                                      size="sm"
                                      onClick={() =>
                                        void pveMutate(activeCluster.id, 'PUT', `${base}/config`, {
                                          [k]: 'none,media=cdrom',
                                        })
                                          .then(() => {
                                            toast('ISO ejected', 'success');
                                            void loadConfig();
                                          })
                                          .catch((err) => toast(err.message, 'error'))
                                      }
                                    >
                                      Eject
                                    </Button>
                                  )}
                                </>
                              )}
                              {isDisk && (
                                <>
                                  <Button size="sm" onClick={() => setResizeTarget(k)}>
                                    Resize
                                  </Button>
                                  <Button
                                    size="sm"
                                    onClick={() => {
                                      setMoveTargetKey(k);
                                      setMoveStorage(diskStorages[0] || 'local-lvm');
                                      setMoveDeleteSource(true);
                                    }}
                                  >
                                    <ArrowRightLeft className="h-3 w-3" /> Move
                                  </Button>
                                </>
                              )}
                              {isDetachable && (
                                <Button
                                  size="sm"
                                  variant="danger"
                                  onClick={() => setDetachKey(k)}
                                  title="Detach / Remove"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </Button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {tab === 'cloudinit' && (
        <Card className="space-y-4 max-w-2xl">
          {guestType === 'qemu' ? (
            <>
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">Cloud-Init Configuration</h3>
                {isAdmin && (
                  <Button
                    size="sm"
                    onClick={() =>
                      void pveMutate(activeCluster.id, 'PUT', `${base}/cloudinit`, {})
                        .then(() => toast('Cloud-Init image regenerated', 'success'))
                        .catch((err) => toast(err.message, 'error'))
                    }
                  >
                    Regenerate Image
                  </Button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Input label="User" value={ciUser} onChange={(e) => setCiUser(e.target.value)} />
                <Input
                  label="Password (leave blank to keep)"
                  type="password"
                  value={ciPassword}
                  onChange={(e) => setCiPassword(e.target.value)}
                />
              </div>
              <Input
                label="IP Config (ipconfig0)"
                placeholder="ip=dhcp or ip=192.0.2.50/24,gw=192.0.2.1"
                value={ciIp0}
                onChange={(e) => setCiIp0(e.target.value)}
              />
              <div className="grid grid-cols-2 gap-3">
                <Input label="DNS Server" value={ciNameserver} onChange={(e) => setCiNameserver(e.target.value)} />
                <Input label="Search Domain" value={ciSearch} onChange={(e) => setCiSearch(e.target.value)} />
              </div>
              <label className="block space-y-1.5">
                <span className="block text-xs font-medium text-[var(--text-secondary)]">SSH Public Keys</span>
                <textarea
                  rows={3}
                  value={ciSshKeys}
                  onChange={(e) => setCiSshKeys(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-2.5 text-xs font-mono-code text-[var(--text-primary)]"
                />
              </label>
              {isAdmin && (
                <div className="flex justify-end">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      const payload: Record<string, unknown> = {
                        ciuser: ciUser || undefined,
                        ipconfig0: ciIp0 || undefined,
                        nameserver: ciNameserver || undefined,
                        searchdomain: ciSearch || undefined,
                        sshkeys: ciSshKeys ? encodeURIComponent(ciSshKeys) : undefined,
                      };
                      if (ciPassword) payload.cipassword = ciPassword;
                      void pveMutate(activeCluster.id, 'PUT', `${base}/config`, payload)
                        .then(() => {
                          toast('Cloud-Init settings saved', 'success');
                          setCiPassword('');
                          void loadConfig();
                        })
                        .catch((err) => toast(err.message, 'error'));
                    }}
                  >
                    <Save className="h-3.5 w-3.5" /> Save Cloud-Init
                  </Button>
                </div>
              )}
            </>
          ) : (
            <>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">LXC Network (net0)</h3>
              <Input
                label="net0 Configuration"
                placeholder="name=eth0,bridge=vmbr0,ip=dhcp"
                value={lxcNet0}
                onChange={(e) => setLxcNet0(e.target.value)}
              />
              {isAdmin && (
                <div className="flex justify-end">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() =>
                      void pveMutate(activeCluster.id, 'PUT', `${base}/config`, { net0: lxcNet0 })
                        .then(() => {
                          toast('Network interface updated', 'success');
                          void loadConfig();
                        })
                        .catch((err) => toast(err.message, 'error'))
                    }
                  >
                    <Save className="h-3.5 w-3.5" /> Save Network
                  </Button>
                </div>
              )}
            </>
          )}
        </Card>
      )}

      {tab === 'options' && (
        <Card className="space-y-4 max-w-2xl">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">Guest Options</h3>
            {isAdmin && (
              <Button size="sm" onClick={() => setTemplateConfirmOpen(true)}>
                Convert to Template
              </Button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Input
              label={guestType === 'qemu' ? 'Name' : 'Hostname'}
              value={optName}
              onChange={(e) => setOptName(e.target.value)}
            />
            <Input label="OS Type" value={optOsType} onChange={(e) => setOptOsType(e.target.value)} />
          </div>
          {guestType === 'lxc' && (
            <Input
              label="Features"
              placeholder="nesting=1,keyctl=1"
              value={optFeatures}
              onChange={(e) => setOptFeatures(e.target.value)}
            />
          )}
          <div className="flex flex-wrap gap-6 pt-1">
            <Switch checked={optOnboot} onChange={setOptOnboot} label="Start at boot" />
            <Switch checked={optProtection} onChange={setOptProtection} label="Protection" />
            {guestType === 'qemu' && (
              <Switch checked={optAgent} onChange={setOptAgent} label="QEMU Guest Agent" />
            )}
          </div>
          {isAdmin && (
            <div className="flex justify-end pt-2">
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  const payload: Record<string, unknown> = {
                    onboot: optOnboot ? 1 : 0,
                    protection: optProtection ? 1 : 0,
                    ostype: optOsType || undefined,
                  };
                  if (guestType === 'qemu') {
                    payload.name = optName || undefined;
                    payload.agent = optAgent ? '1' : '0';
                  } else {
                    payload.hostname = optName || undefined;
                    payload.features = optFeatures || undefined;
                  }
                  void pveMutate(activeCluster.id, 'PUT', `${base}/config`, payload)
                    .then(() => {
                      toast('Options saved', 'success');
                      void loadConfig();
                    })
                    .catch((err) => toast(err.message, 'error'));
                }}
              >
                <Save className="h-3.5 w-3.5" /> Save Options
              </Button>
            </div>
          )}
        </Card>
      )}

      {tab === 'snapshots' && (
        <div className="space-y-3">
          {canOperate && (
            <div className="flex justify-end">
              <Button variant="primary" size="sm" onClick={() => setSnapModalOpen(true)}>
                <Plus className="h-3.5 w-3.5" /> Take Snapshot
              </Button>
            </div>
          )}
          <Card padding="p-0" className="overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-4 py-3 font-medium">Name</th>
                  <th className="px-4 py-3 font-medium">Description</th>
                  <th className="px-4 py-3 font-medium">Created</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {snapshots
                  .filter((s) => s.name !== 'current')
                  .map((s) => (
                    <tr key={s.name}>
                      <td className="px-4 py-2.5 font-mono-code font-semibold flex items-center gap-2">
                        <Camera className="h-3.5 w-3.5 text-[var(--accent)]" />
                        {s.name}
                      </td>
                      <td className="px-4 py-2.5 text-[var(--text-secondary)]">
                        {s.description || '—'}
                      </td>
                      <td className="px-4 py-2.5 text-[var(--text-secondary)]">
                        {formatDateTime(s.snaptime)}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {canOperate && (
                          <div className="inline-flex gap-1">
                            <Button
                              size="sm"
                              onClick={() =>
                                void pveMutate(
                                  activeCluster.id,
                                  'POST',
                                  `${base}/snapshot/${encodeURIComponent(s.name)}/rollback`,
                                  {}
                                )
                                  .then((upid) => {
                                    trackTask(
                                      activeCluster.id,
                                      node,
                                      upid,
                                      `Rollback ${displayName} → ${s.name}`
                                    );
                                    toast(`Rolling back to ${s.name}`, 'info');
                                  })
                                  .catch((err) => toast(err.message, 'error'))
                              }
                            >
                              Rollback
                            </Button>
                            <Button
                              size="sm"
                              variant="danger"
                              onClick={() =>
                                void pveMutate(
                                  activeCluster.id,
                                  'DELETE',
                                  `${base}/snapshot/${encodeURIComponent(s.name)}`
                                )
                                  .then((upid) => {
                                    trackTask(
                                      activeCluster.id,
                                      node,
                                      upid,
                                      `Delete snapshot ${s.name}`
                                    );
                                    toast(`Snapshot ${s.name} deleted`, 'success');
                                    setSnapshots((prev) => prev.filter((item) => item.name !== s.name));
                                  })
                                  .catch((err) => toast(err.message, 'error'))
                              }
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                {snapshots.filter((s) => s.name !== 'current').length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-[var(--text-muted)]">
                      No snapshots taken yet
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </Card>
        </div>
      )}

      {tab === 'backups' && (
        <div className="space-y-3">
          {canOperate && (
            <div className="flex justify-end gap-2">
              <Button size="sm" onClick={() => void loadGuestBackups()}>
                Refresh
              </Button>
              <Button variant="primary" size="sm" onClick={() => setBackupOpen(true)}>
                <Archive className="h-3.5 w-3.5" /> Backup Now
              </Button>
            </div>
          )}
          <Card padding="p-0" className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-3 font-medium">Archive</th>
                    <th className="px-4 py-3 font-medium">Storage</th>
                    <th className="px-4 py-3 font-medium">Size</th>
                    <th className="px-4 py-3 font-medium">Created</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    {isAdmin && <th className="px-4 py-3 font-medium text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {guestBackups.map((bk) => (
                    <tr key={bk.volid} className="hover:bg-[var(--bg-hover)]/40">
                      <td className="px-4 py-2.5 font-mono-code text-[var(--text-primary)]">
                        {bk.volid}
                      </td>
                      <td className="px-4 py-2.5 text-[var(--text-secondary)]">{bk.storage}</td>
                      <td className="px-4 py-2.5">{formatBytes(bk.size)}</td>
                      <td className="px-4 py-2.5 text-[var(--text-secondary)]">
                        {formatDateTime(bk.ctime)}
                      </td>
                      <td className="px-4 py-2.5">
                        {bk.protected ? (
                          <Badge tone="info">
                            <Lock className="h-3 w-3" /> Protected
                          </Badge>
                        ) : (
                          <Badge tone="neutral">Standard</Badge>
                        )}
                      </td>
                      {isAdmin && (
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <Button
                              size="sm"
                              onClick={() => {
                                setRestoreTarget(bk);
                                setRestoreStorage(diskStorages[0] || 'local-lvm');
                                setRestoreForce(true);
                              }}
                            >
                              <RotateCcw className="h-3 w-3" /> Restore
                            </Button>
                            <Button
                              size="sm"
                              onClick={() => void handleToggleProtectBackup(bk)}
                              title={bk.protected ? 'Remove protection' : 'Protect backup'}
                            >
                              {bk.protected ? (
                                <Unlock className="h-3 w-3" />
                              ) : (
                                <Lock className="h-3 w-3" />
                              )}
                            </Button>
                            <Button
                              size="sm"
                              variant="danger"
                              disabled={Boolean(bk.protected)}
                              onClick={() => setDeleteBackupTarget(bk)}
                            >
                              <Trash2 className="h-3 w-3" />
                            </Button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                  {!backupsLoading && guestBackups.length === 0 && (
                    <tr>
                      <td colSpan={isAdmin ? 6 : 5} className="px-4 py-8 text-center text-[var(--text-muted)]">
                        No backups found for #{vmidNum} on node {node}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {tab === 'firewall' && (
        <FirewallPanel
          clusterId={activeCluster.id}
          basePath={`${base}/firewall`}
          scope="guest"
          title={`${guestType === 'qemu' ? 'VM' : 'LXC'} Firewall · ${displayName}`}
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
                  <td className="px-4 py-2 font-medium">{String(t.type)}</td>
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

      {/* Modals */}
      <Modal open={addHwOpen} onClose={() => setAddHwOpen(false)} title={guestType === 'qemu' ? 'Add VM Hardware' : 'Add Container Resource'}>
        <form onSubmit={handleAddHardware} className="space-y-3">
          <Select
            label="Resource Type"
            value={addHwType}
            onChange={(e) => setAddHwType(e.target.value as 'disk' | 'net' | 'cdrom' | 'mp')}
          >
            {guestType === 'qemu' ? (
              <>
                <option value="disk">Hard Disk</option>
                <option value="net">Network Device</option>
                <option value="cdrom">CD/DVD Drive (ISO)</option>
              </>
            ) : (
              <>
                <option value="mp">Mount Point</option>
                <option value="net">Network Device</option>
              </>
            )}
          </Select>

          {(addHwType === 'disk' || addHwType === 'mp') && (
            <>
              {guestType === 'qemu' && (
                <Select label="Bus" value={hwBus} onChange={(e) => setHwBus(e.target.value)}>
                  <option value="scsi">VirtIO SCSI (scsi)</option>
                  <option value="virtio">VirtIO Block (virtio)</option>
                  <option value="sata">SATA (sata)</option>
                </Select>
              )}
              {diskStorages.length > 0 ? (
                <Select label="Storage" value={hwStorage} onChange={(e) => setHwStorage(e.target.value)}>
                  {diskStorages.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </Select>
              ) : (
                <Input label="Storage" value={hwStorage} onChange={(e) => setHwStorage(e.target.value)} required />
              )}
              <Input
                label="Size (GiB)"
                type="number"
                min={1}
                value={hwSizeGb}
                onChange={(e) => setHwSizeGb(e.target.value)}
                required
              />
              {addHwType === 'mp' && (
                <Input
                  label="Container Mount Path"
                  placeholder="/mnt/data"
                  value={hwMountPath}
                  onChange={(e) => setHwMountPath(e.target.value)}
                  required
                />
              )}
            </>
          )}

          {addHwType === 'net' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <Input label="Bridge" value={hwBridge} onChange={(e) => setHwBridge(e.target.value)} required />
                {guestType === 'qemu' ? (
                  <Select label="Model" value={hwNicModel} onChange={(e) => setHwNicModel(e.target.value)}>
                    <option value="virtio">VirtIO (paravirtualized)</option>
                    <option value="e1000">Intel E1000</option>
                    <option value="rtl8139">Realtek RTL8139</option>
                  </Select>
                ) : (
                  <Input label="Interface Name" value={hwNicName} onChange={(e) => setHwNicName(e.target.value)} required />
                )}
              </div>
              {guestType === 'lxc' && (
                <Input label="IPv4 (dhcp or CIDR)" value={hwNicIp} onChange={(e) => setHwNicIp(e.target.value)} />
              )}
              <Input
                label="VLAN Tag (optional)"
                type="number"
                value={hwVlanTag}
                onChange={(e) => setHwVlanTag(e.target.value)}
              />
              <Switch checked={hwFirewall} onChange={setHwFirewall} label="Enable Firewall on NIC" />
            </>
          )}

          {addHwType === 'cdrom' && (
            <Select label="ISO Image" value={hwIso} onChange={(e) => setHwIso(e.target.value)}>
              <option value="none">Do not use any media (empty)</option>
              {nodeIsos.map((iso) => (
                <option key={iso} value={iso}>
                  {iso}
                </option>
              ))}
            </Select>
          )}

          <div className="pt-2 flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setAddHwOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" loading={hwSaving}>
              Add
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(isoTargetKey)}
        onClose={() => setIsoTargetKey(null)}
        title={`Mount / Eject ISO (${isoTargetKey})`}
      >
        <form onSubmit={handleSaveIso} className="space-y-3">
          <Select label="ISO Image" value={isoSelected} onChange={(e) => setIsoSelected(e.target.value)}>
            <option value="none">No media (eject)</option>
            {nodeIsos.map((iso) => (
              <option key={iso} value={iso}>
                {iso}
              </option>
            ))}
          </Select>
          <div className="pt-2 flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setIsoTargetKey(null)}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" loading={hwSaving}>
              Apply Media
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(moveTargetKey)}
        onClose={() => setMoveTargetKey(null)}
        title={`Move ${guestType === 'qemu' ? 'Disk' : 'Volume'}: ${moveTargetKey}`}
      >
        <form onSubmit={handleMoveDisk} className="space-y-3">
          {diskStorages.length > 0 ? (
            <Select label="Target Storage" value={moveStorage} onChange={(e) => setMoveStorage(e.target.value)}>
              {diskStorages.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
          ) : (
            <Input label="Target Storage" value={moveStorage} onChange={(e) => setMoveStorage(e.target.value)} required />
          )}
          <Switch
            checked={moveDeleteSource}
            onChange={setMoveDeleteSource}
            label="Delete original volume after move"
          />
          <div className="pt-2 flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setMoveTargetKey(null)}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" loading={hwSaving}>
              Move Volume
            </Button>
          </div>
        </form>
      </Modal>

      <Modal open={migrateOpen} onClose={() => setMigrateOpen(false)} title={`Migrate ${displayName}`}>
        <form onSubmit={handleMigrate} className="space-y-3">
          <Select label="Target Node" value={migrateTarget} onChange={(e) => setMigrateTarget(e.target.value)}>
            {otherNodes.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
          {guestType === 'qemu' && (
            <Switch
              checked={migrateOnline}
              onChange={setMigrateOnline}
              label="Online (live) migration"
            />
          )}
          <div className="pt-2 flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setMigrateOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" loading={migrateBusy}>
              Start Migration
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(restoreTarget)}
        onClose={() => setRestoreTarget(null)}
        title={`Restore #${vmidNum} from Backup`}
      >
        <form onSubmit={handleRestoreBackup} className="space-y-3">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-2.5 text-xs font-mono-code text-[var(--text-secondary)] break-all">
            {restoreTarget?.volid}
          </div>
          {diskStorages.length > 0 ? (
            <Select label="Target Storage" value={restoreStorage} onChange={(e) => setRestoreStorage(e.target.value)}>
              {diskStorages.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
          ) : (
            <Input
              label="Target Storage"
              value={restoreStorage}
              onChange={(e) => setRestoreStorage(e.target.value)}
              required
            />
          )}
          <Switch
            checked={restoreForce}
            onChange={setRestoreForce}
            label="Overwrite existing guest (force restore)"
          />
          <div className="pt-2 flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setRestoreTarget(null)}>
              Cancel
            </Button>
            <Button variant="danger" type="submit" loading={hwSaving}>
              Restore Backup
            </Button>
          </div>
        </form>
      </Modal>

      <Modal open={snapModalOpen} onClose={() => setSnapModalOpen(false)} title="Take Snapshot">
        <div className="space-y-3">
          <Input label="Snapshot Name" value={snapName} onChange={(e) => setSnapName(e.target.value)} required />
          <Input label="Description" value={snapDesc} onChange={(e) => setSnapDesc(e.target.value)} />
          <div className="pt-2 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setSnapModalOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                const trimmedName = snapName.trim();
                if (!trimmedName) {
                  toast('Snapshot name is required', 'error');
                  return;
                }
                void pveMutate(activeCluster.id, 'POST', `${base}/snapshot`, {
                  snapname: trimmedName,
                  description: snapDesc || undefined,
                })
                  .then((upid) => {
                    trackTask(activeCluster.id, node, upid, `Snapshot '${trimmedName}' (${displayName})`);
                    toast(`Snapshot '${trimmedName}' queued`, 'success');
                    setSnapModalOpen(false);
                    setSnapName('');
                    setSnapDesc('');
                    void loadSnapshots();
                  })
                  .catch((err) => toast(err.message, 'error'));
              }}
            >
              Take Snapshot
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(resizeTarget)}
        onClose={() => setResizeTarget(null)}
        title={`Resize Disk: ${resizeTarget}`}
      >
        <div className="space-y-3">
          <Input
            label="Size Increment (e.g. +10G)"
            value={resizeAmount}
            onChange={(e) => setResizeAmount(e.target.value)}
          />
          <div className="pt-2 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setResizeTarget(null)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                resizeTarget &&
                void pveMutate(activeCluster.id, 'PUT', `${base}/resize`, {
                  disk: resizeTarget,
                  size: resizeAmount,
                })
                  .then(() => {
                    toast('Disk resized', 'success');
                    setResizeTarget(null);
                    void loadConfig();
                  })
                  .catch((err) => toast(err.message, 'error'))
              }
            >
              Resize Disk
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={cloneOpen} onClose={() => setCloneOpen(false)} title={`Clone ${displayName}`}>
        <div className="space-y-3">
          <Input label="New ID" type="number" value={cloneNewId} onChange={(e) => setCloneNewId(e.target.value)} />
          <Input label="New Name" value={cloneName} onChange={(e) => setCloneName(e.target.value)} />
          <div className="pt-2 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setCloneOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                void pveMutate(activeCluster.id, 'POST', `${base}/clone`, {
                  newid: Number(cloneNewId),
                  ...(guestType === 'qemu' ? { name: cloneName } : { hostname: cloneName }),
                })
                  .then((upid) => {
                    trackTask(activeCluster.id, node, upid, `Clone ${displayName} → #${cloneNewId}`);
                    toast(`Clone to #${cloneNewId} queued`, 'success');
                    setCloneOpen(false);
                  })
                  .catch((err) => toast(err.message, 'error'))
              }
            >
              Clone
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={backupOpen} onClose={() => setBackupOpen(false)} title={`Backup ${displayName}`}>
        <div className="space-y-3">
          {backupStorages.length > 0 ? (
            <Select label="Target Storage" value={backupStorage} onChange={(e) => setBackupStorage(e.target.value)}>
              {backupStorages.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
          ) : (
            <Input label="Target Storage" value={backupStorage} onChange={(e) => setBackupStorage(e.target.value)} />
          )}
          <Select label="Mode" value={backupMode} onChange={(e) => setBackupMode(e.target.value)}>
            <option value="snapshot">Snapshot</option>
            <option value="suspend">Suspend</option>
            <option value="stop">Stop</option>
          </Select>
          <div className="pt-2 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setBackupOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() =>
                void pveMutate(activeCluster.id, 'POST', `/nodes/${encodeURIComponent(node)}/vzdump`, {
                  vmid: vmidNum,
                  storage: backupStorage,
                  mode: backupMode,
                  compress: 'zstd',
                })
                  .then((upid) => {
                    trackTask(activeCluster.id, node, upid, `Backup ${displayName}`);
                    toast('Backup queued', 'success');
                    setBackupOpen(false);
                  })
                  .catch((err) => toast(err.message, 'error'))
              }
            >
              Start Backup
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={computeOpen} onClose={() => setComputeOpen(false)} title="Edit Compute Resources">
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            {guestType === 'qemu' && (
              <Input
                label="Sockets"
                type="number"
                value={computeSockets}
                onChange={(e) => setComputeSockets(e.target.value)}
              />
            )}
            <Input
              label="Cores"
              type="number"
              value={computeCores}
              onChange={(e) => setComputeCores(e.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Memory (MiB)"
              type="number"
              value={computeMemory}
              onChange={(e) => setComputeMemory(e.target.value)}
            />
            {guestType === 'lxc' && (
              <Input
                label="Swap (MiB)"
                type="number"
                value={computeSwap}
                onChange={(e) => setComputeSwap(e.target.value)}
              />
            )}
          </div>
          <div className="pt-2 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setComputeOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                const payload: Record<string, unknown> = {
                  cores: Number(computeCores),
                  memory: Number(computeMemory),
                };
                if (guestType === 'qemu') {
                  payload.sockets = Number(computeSockets);
                } else {
                  payload.swap = Number(computeSwap);
                }
                void pveMutate(activeCluster.id, 'PUT', `${base}/config`, payload)
                  .then(() => {
                    toast('Compute resources updated', 'success');
                    setComputeOpen(false);
                    void loadConfig();
                  })
                  .catch((err) => toast(err.message, 'error'));
              }}
            >
              Save
            </Button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(detachKey)}
        onClose={() => setDetachKey(null)}
        onConfirm={() => void handleDetachHardware()}
        title={`Detach / Remove ${detachKey}`}
        message={`Detach '${detachKey}' from ${displayName}? (Detached VM disks become unused disks until deleted.)`}
        confirmLabel="Detach"
        loading={hwSaving}
      />

      <ConfirmDialog
        open={Boolean(deleteBackupTarget)}
        onClose={() => setDeleteBackupTarget(null)}
        onConfirm={() => void handleDeleteBackup()}
        title="Delete Backup Archive"
        message={`Permanently delete backup '${deleteBackupTarget?.volid}'?`}
        confirmLabel="Delete"
        loading={hwSaving}
      />

      <ConfirmDialog
        open={templateConfirmOpen}
        onClose={() => setTemplateConfirmOpen(false)}
        onConfirm={() => {
          void pveMutate(activeCluster.id, 'POST', `${base}/template`, {})
            .then(() => {
              toast(`${displayName} converted to template`, 'success');
              setTemplateConfirmOpen(false);
              void loadConfig();
              void loadStatus();
              void refreshResources();
            })
            .catch((err) => toast(err.message, 'error'));
        }}
        title={`Convert ${displayName} to Template`}
        message={`Converting ${guestType.toUpperCase()} #${vmid} to a template is irreversible. Continue?`}
        confirmLabel="Convert"
      />

      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => {
          void pveMutate(activeCluster.id, 'DELETE', base)
            .then((upid) => {
              trackTask(activeCluster.id, node, upid, `Delete ${displayName}`);
              toast(`${displayName} deleted`, 'success');
              setDeleteOpen(false);
              void refreshResources();
              navigate('/');
            })
            .catch((err) => toast(err.message, 'error'));
        }}
        title={`Delete ${displayName}`}
        message={`Permanently delete ${guestType.toUpperCase()} #${vmid} (${displayName}) and its disks?`}
        confirmLabel="Delete"
      />
    </div>
  );
}
