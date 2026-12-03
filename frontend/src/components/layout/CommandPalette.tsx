import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Box,
  Cpu,
  HardDrive,
  Plus,
  Search,
  Server,
  Settings,
  Users,
  LayoutDashboard,
} from 'lucide-react';
import { useCluster } from '../../contexts/ClusterContext';
import { useAuth } from '../../contexts/AuthContext';
import { StatusDot } from '../ui';

export function CommandPalette({
  open,
  onClose,
  onCreateVm,
  onCreateLxc,
}: {
  open: boolean;
  onClose: () => void;
  onCreateVm: () => void;
  onCreateLxc: () => void;
}) {
  const [query, setQuery] = useState('');
  const { resources } = useCluster();
  const { user } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (open) setQuery('');
  }, [open]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const result: Array<{
      id: string;
      label: string;
      sub: string;
      status?: string;
      icon: React.ReactNode;
      action: () => void;
    }> = [
      {
        id: 'nav-dc',
        label: 'Datacenter Overview',
        sub: 'Cluster summary, storage, firewall, backups',
        icon: <LayoutDashboard className="h-4 w-4 text-[var(--accent)]" />,
        action: () => navigate('/'),
      },
    ];

    if (user?.role === 'admin') {
      result.push(
        {
          id: 'act-vm',
          label: 'Create Virtual Machine (QEMU)',
          sub: 'Launch multi-step VM wizard',
          icon: <Plus className="h-4 w-4 text-[var(--accent)]" />,
          action: onCreateVm,
        },
        {
          id: 'act-ct',
          label: 'Create LXC Container',
          sub: 'Launch multi-step container wizard',
          icon: <Plus className="h-4 w-4 text-[var(--accent)]" />,
          action: onCreateLxc,
        },
        {
          id: 'nav-users',
          label: 'Users & Access Control',
          sub: 'Manage Vex users, roles, and audit logs',
          icon: <Users className="h-4 w-4 text-[var(--text-secondary)]" />,
          action: () => navigate('/users'),
        }
      );
    }

    result.push({
      id: 'nav-settings',
      label: 'Settings & Cluster Connections',
      sub: 'Manage Proxmox API connections and account',
      icon: <Settings className="h-4 w-4 text-[var(--text-secondary)]" />,
      action: () => navigate('/settings'),
    });

    for (const r of resources) {
      if (r.type === 'node' && r.node) {
        result.push({
          id: r.id,
          label: `Node: ${r.node}`,
          sub: 'Proxmox VE Host',
          status: r.status,
          icon: <Server className="h-4 w-4 text-sky-400" />,
          action: () => navigate(`/nodes/${encodeURIComponent(r.node!)}`),
        });
      } else if ((r.type === 'qemu' || r.type === 'lxc') && r.node && r.vmid) {
        result.push({
          id: r.id,
          label: `${r.vmid} · ${r.name || `${r.type.toUpperCase()} ${r.vmid}`}`,
          sub: `${r.type === 'qemu' ? 'Virtual Machine' : 'LXC Container'} on ${r.node}`,
          status: r.status,
          icon:
            r.type === 'qemu' ? (
              <Cpu className="h-4 w-4 text-[var(--accent)]" />
            ) : (
              <Box className="h-4 w-4 text-emerald-400" />
            ),
          action: () => navigate(`/nodes/${encodeURIComponent(r.node!)}/${r.type}/${r.vmid}`),
        });
      } else if (r.type === 'storage' && r.node && r.storage) {
        result.push({
          id: r.id,
          label: `Storage: ${r.storage}`,
          sub: `${r.plugintype || 'storage'} on ${r.node}`,
          status: r.status,
          icon: <HardDrive className="h-4 w-4 text-purple-400" />,
          action: () =>
            navigate(`/nodes/${encodeURIComponent(r.node!)}/storage/${encodeURIComponent(r.storage!)}`),
        });
      }
    }

    if (!q) return result.slice(0, 18);
    return result
      .filter((item) => item.label.toLowerCase().includes(q) || item.sub.toLowerCase().includes(q))
      .slice(0, 20);
  }, [query, resources, navigate, onCreateVm, onCreateLxc, user?.role]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/65 backdrop-blur-xs pt-[12vh] px-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--border-subtle)] px-4 py-3">
          <Search className="h-4 w-4 text-[var(--text-muted)]" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to node, VM, container, storage, or action..."
            className="w-full bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          <kbd className="rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
            ESC
          </kbd>
        </div>

        <div className="max-h-96 overflow-y-auto p-2">
          {items.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--text-muted)]">
              No matching resources or actions
            </div>
          ) : (
            items.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  item.action();
                  onClose();
                }}
                className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  {item.icon}
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-[var(--text-primary)]">
                      {item.label}
                    </div>
                    <div className="truncate text-xs text-[var(--text-muted)]">{item.sub}</div>
                  </div>
                </div>
                {item.status && <StatusDot status={item.status} />}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
