import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Box,
  Cpu,
  Play,
  RotateCw,
  Search,
  Square,
  Tag,
  Terminal,
  X,
} from 'lucide-react';
import { useCluster } from '../../contexts/ClusterContext';
import { useAuth } from '../../contexts/AuthContext';
import { useTaskTracker } from '../../contexts/TaskTrackerContext';
import { pveMutate } from '../../lib/api';
import { formatBytes, formatPct, formatUptime } from '../../lib/format';
import { Badge, Button, Card, StatusDot, useToast } from '../ui';
import type { PveResource } from '../../types';

const TAG_PALETTES = [
  'bg-sky-500/15 text-sky-400 border-sky-500/30',
  'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  'bg-violet-500/15 text-violet-400 border-violet-500/30',
  'bg-amber-500/15 text-amber-400 border-amber-500/30',
  'bg-rose-500/15 text-rose-400 border-rose-500/30',
  'bg-cyan-500/15 text-cyan-400 border-cyan-500/30',
  'bg-fuchsia-500/15 text-fuchsia-400 border-fuchsia-500/30',
  'bg-lime-500/15 text-lime-400 border-lime-500/30',
];

function tagColorClass(tag: string): string {
  let hash = 0;
  for (let i = 0; i < tag.length; i++) {
    hash = (hash * 31 + tag.charCodeAt(i)) >>> 0;
  }
  return TAG_PALETTES[hash % TAG_PALETTES.length];
}

function parseTags(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(/[;,]/)
    .map((t) => t.trim())
    .filter(Boolean);
}

function MicroBar({ pct }: { pct: number }) {
  const clamped = Math.max(0, Math.min(100, pct));
  const color =
    clamped > 85 ? 'bg-red-500' : clamped > 70 ? 'bg-amber-400' : 'bg-[var(--accent)]';
  return (
    <div className="mt-1 h-1.5 w-20 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
      <div className={`h-full rounded-full transition-all ${color}`} style={{ width: `${clamped}%` }} />
    </div>
  );
}

type SortKey = 'vmid' | 'name' | 'node' | 'status' | 'cpu' | 'mem' | 'uptime';
type SortDirection = 'asc' | 'desc';

function statusRank(status?: string): number {
  switch ((status || '').toLowerCase()) {
    case 'stopped':
      return 1;
    case 'paused':
      return 2;
    case 'running':
      return 3;
    default:
      return 0;
  }
}

function compareGuests(a: PveResource, b: PveResource, key: SortKey, dir: SortDirection): number {
  let cmp = 0;
  switch (key) {
    case 'vmid':
      cmp = (a.vmid ?? 0) - (b.vmid ?? 0);
      break;
    case 'name': {
      const aName = a.name || `${a.type}-${a.vmid ?? ''}`;
      const bName = b.name || `${b.type}-${b.vmid ?? ''}`;
      cmp = aName.localeCompare(bName, undefined, { numeric: true, sensitivity: 'base' });
      break;
    }
    case 'node':
      cmp = (a.node || '').localeCompare(b.node || '', undefined, {
        numeric: true,
        sensitivity: 'base',
      });
      break;
    case 'status': {
      cmp = statusRank(a.status) - statusRank(b.status);
      if (cmp === 0) {
        cmp = (a.status || '').localeCompare(b.status || '', undefined, { sensitivity: 'base' });
      }
      break;
    }
    case 'cpu':
      cmp = (a.cpu ?? 0) - (b.cpu ?? 0);
      break;
    case 'mem':
      cmp = (a.mem ?? 0) - (b.mem ?? 0);
      if (cmp === 0) {
        cmp = (a.maxmem ?? 0) - (b.maxmem ?? 0);
      }
      break;
    case 'uptime':
      cmp = (a.uptime ?? 0) - (b.uptime ?? 0);
      break;
  }

  if (cmp !== 0) {
    return dir === 'asc' ? cmp : -cmp;
  }
  return (a.vmid ?? 0) - (b.vmid ?? 0);
}

export interface WorkloadsTableProps {
  guests: PveResource[];
  title?: string;
  showNodeColumn?: boolean;
  searchPlaceholder?: string;
  emptyMessage?: string;
  scopeKey?: string;
}

export function WorkloadsTable({
  guests,
  title = 'All VMs & Containers',
  showNodeColumn = true,
  searchPlaceholder,
  emptyMessage = 'No matching virtual machines or containers',
  scopeKey,
}: WorkloadsTableProps) {
  const { activeCluster, resources, refreshResources } = useCluster();
  const { user } = useAuth();
  const { trackTask } = useTaskTracker();
  const { toast } = useToast();
  const navigate = useNavigate();

  const canOperate = user?.role === 'admin' || user?.role === 'operator';

  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'qemu' | 'lxc'>('all');
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>('vmid');
  const [sortDir, setSortDir] = useState<SortDirection>('asc');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

  useEffect(() => {
    setSelectedIds(new Set());
    setTagFilter(null);
  }, [scopeKey]);

  const effectiveSortKey: SortKey = !showNodeColumn && sortKey === 'node' ? 'vmid' : sortKey;

  const toggleSort = (key: SortKey) => {
    if (effectiveSortKey === key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  const backupStoragesByNode = useMemo(() => {
    const byNode = new Map<string, string[]>();
    const all = new Set<string>();
    for (const r of resources) {
      if (
        r.type === 'storage' &&
        r.storage &&
        (r.content || '')
          .split(',')
          .map((c) => c.trim())
          .includes('backup')
      ) {
        all.add(r.storage);
        if (r.node) {
          const list = byNode.get(r.node) ?? [];
          if (!list.includes(r.storage)) {
            list.push(r.storage);
            list.sort();
            byNode.set(r.node, list);
          }
        }
      }
    }
    return { byNode, all: Array.from(all).sort() };
  }, [resources]);

  const filteredAndSortedGuests = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = guests.filter((g) => {
      if (typeFilter !== 'all' && g.type !== typeFilter) return false;
      if (tagFilter && !parseTags(g.tags).includes(tagFilter)) return false;
      if (!q) return true;
      return (
        String(g.vmid).includes(q) ||
        (g.name || '').toLowerCase().includes(q) ||
        (showNodeColumn && (g.node || '').toLowerCase().includes(q)) ||
        (g.tags || '').toLowerCase().includes(q)
      );
    });
    return [...filtered].sort((a, b) => compareGuests(a, b, effectiveSortKey, sortDir));
  }, [guests, search, typeFilter, tagFilter, showNodeColumn, effectiveSortKey, sortDir]);

  if (!activeCluster) return null;

  const selectedGuests = filteredAndSortedGuests.filter((g) => selectedIds.has(g.id));
  const allFilteredSelected =
    filteredAndSortedGuests.length > 0 &&
    filteredAndSortedGuests.every((g) => selectedIds.has(g.id));

  const toggleSelectAll = () => {
    if (allFilteredSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredAndSortedGuests.map((g) => g.id)));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const quickPower = async (
    targetNode: string,
    type: string,
    vmid: number,
    action: 'start' | 'stop' | 'shutdown' | 'reboot'
  ) => {
    try {
      const upid = await pveMutate(
        activeCluster.id,
        'POST',
        `/nodes/${encodeURIComponent(targetNode)}/${type}/${vmid}/status/${action}`,
        {}
      );
      trackTask(
        activeCluster.id,
        targetNode,
        upid,
        `${action.toUpperCase()} ${type.toUpperCase()} ${vmid}`
      );
      toast(`${action.toUpperCase()} sent to ${type.toUpperCase()} ${vmid}`, 'success');
      setTimeout(() => void refreshResources(), 800);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Action failed', 'error');
    }
  };

  const runBulkAction = async (action: 'start' | 'shutdown' | 'reboot' | 'stop' | 'backup') => {
    if (selectedGuests.length === 0) return;
    setBulkBusy(true);
    let okCount = 0;
    let errCount = 0;

    for (const g of selectedGuests) {
      if (!g.node || !g.vmid) continue;
      try {
        if (action === 'backup') {
          const defaultBkStorage =
            backupStoragesByNode.byNode.get(g.node)?.[0] ||
            backupStoragesByNode.all[0] ||
            'local';
          const upid = await pveMutate(
            activeCluster.id,
            'POST',
            `/nodes/${encodeURIComponent(g.node)}/vzdump`,
            { vmid: g.vmid, storage: defaultBkStorage, mode: 'snapshot', compress: 'zstd' }
          );
          trackTask(activeCluster.id, g.node, upid, `Backup ${g.type.toUpperCase()} ${g.vmid}`);
        } else {
          const upid = await pveMutate(
            activeCluster.id,
            'POST',
            `/nodes/${encodeURIComponent(g.node)}/${g.type}/${g.vmid}/status/${action}`,
            {}
          );
          trackTask(
            activeCluster.id,
            g.node,
            upid,
            `${action.toUpperCase()} ${g.type.toUpperCase()} ${g.vmid}`
          );
        }
        okCount += 1;
      } catch {
        errCount += 1;
      }
    }

    setBulkBusy(false);
    setSelectedIds(new Set());
    toast(
      `Bulk ${action}: ${okCount} queued${errCount > 0 ? `, ${errCount} failed` : ''}`,
      errCount > 0 ? 'info' : 'success'
    );
    setTimeout(() => void refreshResources(), 1000);
  };

  const renderSortHeader = (columnKey: SortKey, label: string) => {
    const active = effectiveSortKey === columnKey;
    return (
      <th
        aria-sort={active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
        className="px-4 py-2.5 font-medium"
      >
        <button
          type="button"
          onClick={() => toggleSort(columnKey)}
          className={`inline-flex items-center gap-1 select-none transition-colors cursor-pointer ${
            active
              ? 'text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
          title={`Sort by ${label} (${active && sortDir === 'asc' ? 'high to low' : 'low to high'})`}
        >
          <span>{label}</span>
          {active ? (
            sortDir === 'asc' ? (
              <ArrowUp className="h-3.5 w-3.5 text-[var(--accent)]" />
            ) : (
              <ArrowDown className="h-3.5 w-3.5 text-[var(--accent)]" />
            )
          ) : (
            <ArrowUpDown className="h-3 w-3 opacity-45" />
          )}
        </button>
      </th>
    );
  };

  const columnCount = 7 + (showNodeColumn ? 1 : 0) + (canOperate ? 1 : 0);

  return (
    <Card padding="p-0" className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">{title}</h2>
          <Badge>{filteredAndSortedGuests.length}</Badge>
          {tagFilter && (
            <button
              type="button"
              onClick={() => setTagFilter(null)}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium cursor-pointer ${tagColorClass(tagFilter)}`}
            >
              <Tag className="h-3 w-3" /> {tagFilter} <X className="h-3 w-3" />
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                searchPlaceholder ||
                (showNodeColumn
                  ? 'Filter by VMID, name, node, tag...'
                  : 'Filter by VMID, name, tag...')
              }
              className="h-8 w-56 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] pl-8 pr-3 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-0.5 text-xs">
            {(['all', 'qemu', 'lxc'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTypeFilter(t)}
                className={`rounded-md px-2.5 py-1 capitalize cursor-pointer ${
                  typeFilter === t
                    ? 'bg-[var(--accent)] text-white'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                {t === 'all' ? 'All' : t === 'qemu' ? 'VMs' : 'LXCs'}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Bulk actions bar */}
      {canOperate && selectedGuests.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--accent-soft)] px-4 py-2 text-xs">
          <span className="font-semibold text-[var(--accent)]">
            {selectedGuests.length} workload{selectedGuests.length === 1 ? '' : 's'} selected
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" loading={bulkBusy} onClick={() => void runBulkAction('start')}>
              <Play className="h-3 w-3 text-emerald-400" /> Start
            </Button>
            <Button size="sm" loading={bulkBusy} onClick={() => void runBulkAction('shutdown')}>
              <Square className="h-3 w-3 text-amber-400" /> Shutdown
            </Button>
            <Button size="sm" loading={bulkBusy} onClick={() => void runBulkAction('reboot')}>
              <RotateCw className="h-3 w-3" /> Reboot
            </Button>
            <Button size="sm" variant="danger" loading={bulkBusy} onClick={() => void runBulkAction('stop')}>
              Stop
            </Button>
            <Button size="sm" loading={bulkBusy} onClick={() => void runBulkAction('backup')}>
              <Archive className="h-3 w-3" /> Backup
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())}>
              Clear
            </Button>
          </div>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
            <tr>
              {canOperate && (
                <th className="w-9 px-3 py-2.5">
                  <input
                    type="checkbox"
                    checked={allFilteredSelected}
                    onChange={toggleSelectAll}
                    aria-label="Select all workloads"
                    className="accent-[var(--accent)] cursor-pointer"
                  />
                </th>
              )}
              {renderSortHeader('vmid', 'VMID')}
              {renderSortHeader('name', 'Name & Tags')}
              {showNodeColumn && renderSortHeader('node', 'Node')}
              {renderSortHeader('status', 'Status')}
              {renderSortHeader('cpu', 'CPU')}
              {renderSortHeader('mem', 'Memory')}
              {renderSortHeader('uptime', 'Uptime')}
              <th className="px-4 py-2.5 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-subtle)]">
            {filteredAndSortedGuests.map((g) => {
              const cpuPct = (g.cpu ?? 0) * 100;
              const memPct = g.maxmem ? ((g.mem ?? 0) / g.maxmem) * 100 : 0;
              const guestTags = parseTags(g.tags);
              return (
                <tr key={g.id} className="hover:bg-[var(--bg-hover)]/45">
                  {canOperate && (
                    <td className="px-3 py-2.5">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(g.id)}
                        onChange={() => toggleSelectOne(g.id)}
                        aria-label={`Select ${g.name || g.vmid}`}
                        className="accent-[var(--accent)] cursor-pointer"
                      />
                    </td>
                  )}
                  <td className="px-4 py-2.5 font-mono-code text-[var(--text-secondary)]">
                    {g.vmid}
                  </td>
                  <td className="px-4 py-2.5">
                    <Link
                      to={`/nodes/${encodeURIComponent(g.node!)}/${g.type}/${g.vmid}`}
                      className="flex items-center gap-2 font-semibold text-[var(--text-primary)] hover:text-[var(--accent)]"
                    >
                      {g.type === 'qemu' ? (
                        <Cpu className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                      ) : (
                        <Box className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      )}
                      <span>{g.name || `${g.type}-${g.vmid}`}</span>
                    </Link>
                    {guestTags.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {guestTags.map((t) => (
                          <button
                            key={t}
                            type="button"
                            onClick={() => setTagFilter(tagFilter === t ? null : t)}
                            className={`rounded-full border px-1.5 py-0 text-[10px] font-medium cursor-pointer hover:opacity-80 ${tagColorClass(t)}`}
                          >
                            {t}
                          </button>
                        ))}
                      </div>
                    )}
                  </td>
                  {showNodeColumn && (
                    <td className="px-4 py-2.5 text-[var(--text-secondary)]">{g.node}</td>
                  )}
                  <td className="px-4 py-2.5">
                    <div className="inline-flex items-center gap-1.5">
                      <StatusDot status={g.status} />
                      <span className="capitalize text-[var(--text-primary)]">{g.status}</span>
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-[var(--text-secondary)]">
                    <div>{formatPct(g.cpu)}</div>
                    <MicroBar pct={cpuPct} />
                  </td>
                  <td className="px-4 py-2.5 text-[var(--text-secondary)]">
                    <div>
                      {formatBytes(g.mem)} / {formatBytes(g.maxmem)}
                    </div>
                    <MicroBar pct={memPct} />
                  </td>
                  <td className="px-4 py-2.5 text-[var(--text-secondary)]">
                    {formatUptime(g.uptime)}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <div className="inline-flex items-center gap-1">
                      {canOperate && g.status !== 'running' && (
                        <Button
                          size="sm"
                          onClick={() => void quickPower(g.node!, g.type, g.vmid!, 'start')}
                          title="Start"
                        >
                          <Play className="h-3 w-3 text-emerald-400" />
                        </Button>
                      )}
                      {canOperate && g.status === 'running' && (
                        <Button
                          size="sm"
                          onClick={() => void quickPower(g.node!, g.type, g.vmid!, 'shutdown')}
                          title="Shutdown"
                        >
                          <Square className="h-3 w-3 text-amber-400" />
                        </Button>
                      )}
                      {canOperate && (
                        <Button
                          size="sm"
                          onClick={() =>
                            navigate(`/nodes/${encodeURIComponent(g.node!)}/${g.type}/${g.vmid}?tab=console`)
                          }
                          title="Console"
                        >
                          <Terminal className="h-3 w-3" />
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {filteredAndSortedGuests.length === 0 && (
              <tr>
                <td colSpan={columnCount} className="px-4 py-8 text-center text-[var(--text-muted)]">
                  {emptyMessage}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
