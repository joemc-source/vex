import React, { useEffect, useState } from 'react';
import { X, Square, RefreshCw } from 'lucide-react';
import { useCluster } from '../../contexts/ClusterContext';
import { useAuth } from '../../contexts/AuthContext';
import { useTaskTracker } from '../../contexts/TaskTrackerContext';
import { pveGet, pveMutate } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import type { PveTask } from '../../types';
import { Badge, Button, useToast } from '../ui';

export function TaskDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { activeCluster, tasks, refreshResources } = useCluster();
  const { user } = useAuth();
  const { focusedTask, clearFocusedTask } = useTaskTracker();
  const { toast } = useToast();
  const [selectedTask, setSelectedTask] = useState<PveTask | null>(null);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [loadingLog, setLoadingLog] = useState(false);

  useEffect(() => {
    if (!open || !focusedTask) return;
    const match = tasks.find((t) => t.upid === focusedTask.upid);
    setSelectedTask(
      match ?? {
        upid: focusedTask.upid,
        node: focusedTask.node,
        pid: 0,
        pstart: 0,
        starttime: Math.floor(Date.now() / 1000),
        type: 'task',
        user: user?.username || '',
      }
    );
    clearFocusedTask();
  }, [open, focusedTask, tasks, user?.username, clearFocusedTask]);

  useEffect(() => {
    if (!open || !activeCluster || !selectedTask) return;
    let active = true;

    const loadLog = async () => {
      setLoadingLog(true);
      try {
        const lines = await pveGet<Array<{ n: number; t: string }>>(
          activeCluster.id,
          `/nodes/${encodeURIComponent(selectedTask.node)}/tasks/${encodeURIComponent(
            selectedTask.upid
          )}/log`,
          { limit: 500 }
        );
        if (active && Array.isArray(lines)) {
          setLogLines(lines.map((l) => l.t));
        }
      } catch {
        // ignore
      } finally {
        if (active) setLoadingLog(false);
      }
    };

    void loadLog();
    const timer = setInterval(() => {
      if (!selectedTask.endtime) void loadLog();
    }, 2500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [open, activeCluster, selectedTask]);

  if (!open) return null;

  const stopTask = async (task: PveTask) => {
    if (!activeCluster) return;
    try {
      await pveMutate(
        activeCluster.id,
        'DELETE',
        `/nodes/${encodeURIComponent(task.node)}/tasks/${encodeURIComponent(task.upid)}`
      );
      toast('Task stop signal sent', 'info');
      void refreshResources();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to stop task', 'error');
    }
  };

  return (
    <div className="fixed inset-y-0 right-0 z-50 flex w-full max-w-2xl flex-col border-l border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl">
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
        <div>
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">Cluster Tasks</h3>
          <p className="text-xs text-[var(--text-secondary)]">
            Recent and running Proxmox VE operations
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" onClick={() => void refreshResources()}>
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </Button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-subtle)]">
        {tasks.map((t) => {
          const running = !t.endtime;
          const ok = t.status === 'OK';
          const isSelected = selectedTask?.upid === t.upid;
          return (
            <div
              key={t.upid}
              onClick={() => setSelectedTask(t)}
              className={`px-5 py-3 cursor-pointer transition-colors ${
                isSelected ? 'bg-[var(--bg-elevated)]' : 'hover:bg-[var(--bg-hover)]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Badge tone={running ? 'info' : ok ? 'success' : 'danger'}>
                    {running ? 'Running' : t.status || 'Finished'}
                  </Badge>
                  <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                    {t.type} {t.id ? `(${t.id})` : ''}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-[11px] text-[var(--text-muted)]">{t.node}</span>
                  {running && user?.role === 'admin' && (
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={(e) => {
                        e.stopPropagation();
                        void stopTask(t);
                      }}
                    >
                      <Square className="h-3 w-3" /> Stop
                    </Button>
                  )}
                </div>
              </div>
              <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                <span>{t.user}</span>
                <span>{formatDateTime(t.starttime)}</span>
              </div>
            </div>
          );
        })}
        {tasks.length === 0 && (
          <div className="py-12 text-center text-xs text-[var(--text-muted)]">No recent tasks</div>
        )}
      </div>

      {selectedTask && (
        <div className="border-t border-[var(--border-strong)] bg-[var(--bg-app)] p-4">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              Task Log: {selectedTask.type}
            </span>
            {loadingLog && <span className="text-[11px] text-[var(--text-muted)]">Updating...</span>}
          </div>
          <pre className="h-44 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-black/50 p-3 text-[11px] text-zinc-200 font-mono-code whitespace-pre-wrap">
            {logLines.length > 0 ? logLines.join('\n') : 'No log output'}
          </pre>
        </div>
      )}
    </div>
  );
}
