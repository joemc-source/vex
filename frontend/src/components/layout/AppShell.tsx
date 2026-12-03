import React, { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  Box,
  ChevronDown,
  ChevronRight,
  Cpu,
  HardDrive,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Plus,
  Search,
  Server,
  Settings,
  Sun,
  Users,
  X,
  PanelLeftClose,
  PanelLeft,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useCluster } from '../../contexts/ClusterContext';
import { useTaskTracker } from '../../contexts/TaskTrackerContext';
import { useTheme } from '../../contexts/ThemeContext';
import { APP_VERSION } from '../../lib/version';
import { Badge, Button, StatusDot, VexLogo } from '../ui';
import { CommandPalette } from './CommandPalette';
import { TaskDrawer } from './TaskDrawer';
import { CreateVmModal } from '../wizards/CreateVmModal';
import { CreateLxcModal } from '../wizards/CreateLxcModal';

export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const { clusters, activeCluster, setActiveClusterId, resources, tasks, resourceError } =
    useCluster();
  const { theme, toggleTheme } = useTheme();
  const { drawerOpen: tasksOpen, setDrawerOpen: setTasksOpen } = useTaskTracker();
  const location = useLocation();
  const navigate = useNavigate();

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [expandedNodes, setExpandedNodes] = useState<Record<string, boolean>>({});
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [createVmOpen, setCreateVmOpen] = useState(false);
  const [createLxcOpen, setCreateLxcOpen] = useState(false);

  useEffect(() => {
    setMobileNavOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setPaletteOpen(false);
        setMobileNavOpen(false);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const tree = useMemo(() => {
    const nodes = resources
      .filter((r) => r.type === 'node' && r.node)
      .sort((a, b) => (a.node || '').localeCompare(b.node || ''));

    return nodes.map((node) => {
      const nodeName = node.node!;
      const guests = resources
        .filter((r) => (r.type === 'qemu' || r.type === 'lxc') && r.node === nodeName)
        .sort((a, b) => (a.vmid ?? 0) - (b.vmid ?? 0));
      const storages = resources
        .filter((r) => r.type === 'storage' && r.node === nodeName)
        .sort((a, b) => (a.storage || '').localeCompare(b.storage || ''));
      return { node, guests, storages };
    });
  }, [resources]);

  const runningTasksCount = tasks.filter((t) => !t.endtime).length;

  const renderSidebarInner = (collapsed: boolean, isMobile = false) => (
    <>
      <div className="flex h-14 items-center justify-between border-b border-[var(--border-subtle)] px-3.5">
        <Link to="/" className="flex items-center gap-2.5 min-w-0">
          <VexLogo size={28} />
          {!collapsed && (
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-bold tracking-tight text-[var(--text-primary)]">
                  Vex
                </span>
                <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono-code text-[10px] font-medium text-[var(--text-muted)]">
                  v{APP_VERSION}
                </span>
              </div>
              <div className="text-[10px] font-medium text-[var(--text-muted)]">
                PROXMOX CONTROL
              </div>
            </div>
          )}
        </Link>
        {isMobile ? (
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setSidebarCollapsed((v) => !v)}
            className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {sidebarCollapsed ? <PanelLeft className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
          </button>
        )}
      </div>

      {!collapsed && clusters.length > 0 && (
        <div className="border-b border-[var(--border-subtle)] p-2.5">
          <select
            value={activeCluster?.id || ''}
            onChange={(e) => setActiveClusterId(e.target.value)}
            className="w-full h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-xs font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
          >
            {clusters.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.host})
              </option>
            ))}
          </select>
        </div>
      )}

      <nav className="flex-1 overflow-y-auto p-2 space-y-1">
        <Link
          to="/"
          className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors ${
            location.pathname === '/'
              ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
          }`}
        >
          <LayoutDashboard className="h-4 w-4 shrink-0" />
          {!collapsed && <span>Datacenter</span>}
        </Link>

        {!collapsed && (
          <div className="pt-2 pb-1 px-2.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Infrastructure
          </div>
        )}

        {tree.map(({ node, guests, storages }) => {
          const nodeName = node.node!;
          const expanded = expandedNodes[nodeName] ?? true;
          const nodePath = `/nodes/${encodeURIComponent(nodeName)}`;
          const isNodeActive = location.pathname === nodePath;

          return (
            <div key={nodeName} className="space-y-0.5">
              <div className="flex items-center">
                {!collapsed && (
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedNodes((prev) => ({ ...prev, [nodeName]: !expanded }))
                    }
                    className="rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    {expanded ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}
                <Link
                  to={nodePath}
                  className={`flex flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors min-w-0 ${
                    isNodeActive
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Server className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                  {!collapsed && (
                    <>
                      <span className="truncate flex-1">{nodeName}</span>
                      <StatusDot status={node.status} />
                    </>
                  )}
                </Link>
              </div>

              {!collapsed && expanded && (
                <div className="ml-4 space-y-0.5 border-l border-[var(--border-subtle)] pl-2">
                  {guests.map((g) => {
                    const gPath = `/nodes/${encodeURIComponent(nodeName)}/${g.type}/${g.vmid}`;
                    const active = location.pathname === gPath;
                    return (
                      <Link
                        key={g.id}
                        to={gPath}
                        className={`flex items-center gap-2 rounded-md px-2 py-1 text-xs transition-colors min-w-0 ${
                          active
                            ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {g.type === 'qemu' ? (
                          <Cpu className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                        ) : (
                          <Box className="h-3 w-3 shrink-0 text-emerald-400" />
                        )}
                        <span className="truncate flex-1">
                          <span className="text-[var(--text-muted)] mr-1">{g.vmid}</span>
                          {g.name || `${g.type}-${g.vmid}`}
                        </span>
                        <StatusDot status={g.status} />
                      </Link>
                    );
                  })}

                  {storages.map((s) => {
                    const sPath = `/nodes/${encodeURIComponent(nodeName)}/storage/${encodeURIComponent(
                      s.storage!
                    )}`;
                    const active = location.pathname === sPath;
                    return (
                      <Link
                        key={s.id}
                        to={sPath}
                        className={`flex items-center gap-2 rounded-md px-2 py-1 text-xs transition-colors min-w-0 ${
                          active
                            ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                            : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <HardDrive className="h-3 w-3 shrink-0 text-purple-400" />
                        <span className="truncate flex-1">{s.storage}</span>
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      <div className="border-t border-[var(--border-subtle)] p-2 space-y-1">
        {user?.role === 'admin' && (
          <Link
            to="/users"
            className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors ${
              location.pathname === '/users'
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Users className="h-4 w-4 shrink-0" />
            {!collapsed && <span>Users & Access</span>}
          </Link>
        )}
        <Link
          to="/settings"
          className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors ${
            location.pathname === '/settings'
              ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Settings className="h-4 w-4 shrink-0" />
          {!collapsed && <span>Settings</span>}
        </Link>

        {/* Logged-in User Card */}
        <div className="pt-2 mt-1 border-t border-[var(--border-subtle)]">
          {collapsed ? (
            <button
              type="button"
              onClick={() => void logout().then(() => navigate('/login'))}
              className="flex w-full items-center justify-center rounded-lg p-2 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-red-400 cursor-pointer"
              title={`${user?.username || 'User'} (${user?.role || ''}) · Sign out`}
            >
              <LogOut className="h-4 w-4" />
            </button>
          ) : (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-xs font-bold uppercase text-[var(--accent)]">
                  {(user?.username || 'U').slice(0, 1)}
                </div>
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                    {user?.username}
                  </div>
                  <div className="mt-0.5">
                    <Badge tone="accent">{user?.role}</Badge>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void logout().then(() => navigate('/login'))}
                className="shrink-0 rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-red-400 cursor-pointer"
                title="Sign out"
                aria-label="Sign out"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );

  return (
    <div className="flex h-screen w-full overflow-hidden bg-[var(--bg-app)]">
      {/* Mobile Slide-Over Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-xs"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-10 flex w-72 max-w-[85vw] flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] shadow-2xl">
            {renderSidebarInner(false, true)}
          </aside>
        </div>
      )}

      {/* Desktop Sidebar */}
      <aside
        className={`hidden md:flex shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] transition-all duration-200 ${
          sidebarCollapsed ? 'w-16' : 'w-64'
        }`}
      >
        {renderSidebarInner(sidebarCollapsed, false)}
      </aside>

      {/* Main Content */}
      <div className="flex flex-1 flex-col min-w-0 overflow-hidden">
        <header className="flex h-14 shrink-0 items-center justify-between gap-2 md:gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 md:px-5">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="md:hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              aria-label="Open navigation menu"
            >
              <Menu className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="flex h-8 w-full max-w-64 items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 text-xs text-[var(--text-muted)] hover:border-[var(--border-strong)] cursor-pointer"
            >
              <span className="flex items-center gap-2 truncate">
                <Search className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">Search nodes, VMs...</span>
              </span>
              <kbd className="hidden sm:inline rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px]">⌘K</kbd>
            </button>
          </div>

          <div className="flex items-center gap-1.5 md:gap-2 shrink-0">
            {user?.role === 'admin' && activeCluster && (
              <>
                <Button size="sm" variant="primary" onClick={() => setCreateVmOpen(true)}>
                  <Plus className="h-3.5 w-3.5" /> <span className="hidden sm:inline">Create</span> VM
                </Button>
                <Button size="sm" onClick={() => setCreateLxcOpen(true)}>
                  <Plus className="h-3.5 w-3.5" /> <span className="hidden sm:inline">Create</span> CT
                </Button>
              </>
            )}

            <Button size="sm" onClick={() => setTasksOpen(true)}>
              <Activity className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Tasks</span>
              {runningTasksCount > 0 && <Badge tone="accent">{runningTasksCount}</Badge>}
            </Button>

            <button
              type="button"
              onClick={toggleTheme}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </header>

        {resourceError && (
          <div className="border-b border-red-500/30 bg-red-500/10 px-5 py-2 text-xs text-red-400">
            Cluster connection warning: {resourceError}
          </div>
        )}

        <main className="flex-1 overflow-y-auto p-3.5 md:p-5">{children}</main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onCreateVm={() => setCreateVmOpen(true)}
        onCreateLxc={() => setCreateLxcOpen(true)}
      />
      <TaskDrawer open={tasksOpen} onClose={() => setTasksOpen(false)} />
      <CreateVmModal open={createVmOpen} onClose={() => setCreateVmOpen(false)} />
      <CreateLxcModal open={createLxcOpen} onClose={() => setCreateLxcOpen(false)} />
    </div>
  );
}
