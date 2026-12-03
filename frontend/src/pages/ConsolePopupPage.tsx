import React, { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Monitor, ShieldAlert, Terminal } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { NoVncConsole } from '../components/console/NoVncConsole';
import { XtermConsole } from '../components/console/XtermConsole';
import { Badge, Button, Card, VexLogo } from '../components/ui';

export function ConsolePopupPage() {
  const { clusterId, node, type, vmid } = useParams<{
    clusterId: string;
    node: string;
    type: string;
    vmid?: string;
  }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuth();

  const isAdmin = user?.role === 'admin';
  const canOperate = isAdmin || user?.role === 'operator';
  const isNode = type === 'node';
  const isGuest = type === 'qemu' || type === 'lxc';
  const numericVmid = vmid ? Number(vmid) : undefined;
  const rawMode = searchParams.get('mode');
  const rawCmd = searchParams.get('cmd');
  const termCmd: 'login' | 'upgrade' | undefined =
    isNode && rawCmd === 'upgrade' && isAdmin ? 'upgrade' : undefined;
  const mode: 'novnc' | 'term' = isNode
    ? 'term'
    : rawMode === 'term'
      ? 'term'
      : 'novnc';

  // Require an explicit confirmation click before auto-connecting to privileged node host shells / upgrades
  const [nodeConfirmed, setNodeConfirmed] = useState(false);

  useEffect(() => {
    setNodeConfirmed(false);
  }, [clusterId, node, type, termCmd]);

  useEffect(() => {
    const label = isNode
      ? termCmd === 'upgrade'
        ? `${node} System Upgrade`
        : `${node} Shell`
      : `${type?.toUpperCase()} ${vmid} (${node})`;
    document.title = `${label} · Vex Console`;
  }, [isNode, node, termCmd, type, vmid]);

  if (!clusterId || !node || (!isNode && (!isGuest || !numericVmid))) {
    return (
      <div className="flex h-screen items-center justify-center bg-[var(--bg-app)] p-6 text-xs text-[var(--text-muted)]">
        Invalid console target.
      </div>
    );
  }

  if (isNode ? !isAdmin : !canOperate) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3 bg-[var(--bg-app)] p-6 text-xs text-[var(--text-secondary)]">
        <p>
          {isNode
            ? 'Proxmox host shell access requires Admin permissions.'
            : 'Console access requires Operator or Admin permissions.'}
        </p>
        <Link to="/">
          <Button size="sm">
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Dashboard
          </Button>
        </Link>
      </div>
    );
  }

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-app)] p-3 gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0 px-1">
        <div className="flex items-center gap-2.5">
          <VexLogo size={22} />
          <span className="text-sm font-bold text-[var(--text-primary)]">
            {isNode
              ? termCmd === 'upgrade'
                ? `${node} System Upgrade`
                : `${node} Host Shell`
              : `${type.toUpperCase()} ${numericVmid}`}
          </span>
          <Badge tone="neutral">{node}</Badge>
        </div>

        <div className="flex items-center gap-1.5">
          {isGuest && (
            <>
              <Button
                size="sm"
                variant={mode === 'novnc' ? 'primary' : 'secondary'}
                onClick={() => setSearchParams({ mode: 'novnc' }, { replace: true })}
              >
                <Monitor className="h-3.5 w-3.5" /> noVNC
              </Button>
              <Button
                size="sm"
                variant={mode === 'term' ? 'primary' : 'secondary'}
                onClick={() => setSearchParams({ mode: 'term' }, { replace: true })}
              >
                <Terminal className="h-3.5 w-3.5" /> Terminal
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0">
        {isNode && !nodeConfirmed ? (
          <div className="flex h-full items-center justify-center p-6">
            <Card className="max-w-md w-full space-y-4">
              <div className="flex items-center gap-2.5 text-amber-400">
                <ShieldAlert className="h-5 w-5 shrink-0" />
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  {termCmd === 'upgrade'
                    ? `Confirm System Upgrade on ${node}`
                    : `Confirm Host Shell Connection to ${node}`}
                </h2>
              </div>
              <p className="text-xs text-[var(--text-secondary)]">
                {termCmd === 'upgrade'
                  ? 'This will launch an interactive APT upgrade session on the Proxmox host. Confirm that you intentionally opened this link.'
                  : 'This will open a privileged Proxmox host terminal session. Confirm that you intentionally opened this console.'}
              </p>
              <div className="flex items-center justify-end gap-2">
                <Link to={`/nodes/${encodeURIComponent(node)}`}>
                  <Button size="sm" variant="secondary">
                    Cancel
                  </Button>
                </Link>
                <Button size="sm" variant="primary" onClick={() => setNodeConfirmed(true)}>
                  <Terminal className="h-3.5 w-3.5" />
                  {termCmd === 'upgrade' ? 'Start Upgrade Terminal' : 'Connect to Host Shell'}
                </Button>
              </div>
            </Card>
          </div>
        ) : mode === 'novnc' && isGuest && numericVmid ? (
          <NoVncConsole
            clusterId={clusterId}
            node={node}
            guestType={type}
            vmid={numericVmid}
            fullViewport
          />
        ) : (
          <XtermConsole
            clusterId={clusterId}
            node={node}
            guestType={isNode ? 'node' : (type as 'qemu' | 'lxc')}
            vmid={numericVmid}
            cmd={termCmd}
            fullViewport
          />
        )}
      </div>
    </div>
  );
}
