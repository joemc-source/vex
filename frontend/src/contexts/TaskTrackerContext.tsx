import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, FileText, Loader2, X } from 'lucide-react';
import { pveGet } from '../lib/api';
import { useCluster } from './ClusterContext';

export interface TrackedTask {
  upid: string;
  clusterId: string;
  node: string;
  label: string;
  state: 'running' | 'ok' | 'error';
  exitStatus?: string;
  startedAt: number;
}

export interface FocusedTaskRef {
  node: string;
  upid: string;
}

interface TaskTrackerContextValue {
  trackedTasks: TrackedTask[];
  drawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;
  focusedTask: FocusedTaskRef | null;
  clearFocusedTask: () => void;
  trackTask: (clusterId: string, node: string, upid: unknown, label: string) => void;
  dismissTask: (upid: string) => void;
  openTaskLog: (node: string, upid: string) => void;
}

const TaskTrackerContext = createContext<TaskTrackerContextValue | null>(null);

export function TaskTrackerProvider({ children }: { children: React.ReactNode }) {
  const { refreshResources } = useCluster();
  const [trackedTasks, setTrackedTasks] = useState<TrackedTask[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [focusedTask, setFocusedTask] = useState<FocusedTaskRef | null>(null);
  const dismissTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismissTask = useCallback((upid: string) => {
    const existingTimer = dismissTimersRef.current.get(upid);
    if (existingTimer) {
      clearTimeout(existingTimer);
      dismissTimersRef.current.delete(upid);
    }
    setTrackedTasks((prev) => prev.filter((t) => t.upid !== upid));
  }, []);

  const scheduleAutoDismiss = useCallback(
    (upid: string, delayMs: number) => {
      if (dismissTimersRef.current.has(upid)) return;
      const timer = setTimeout(() => {
        dismissTimersRef.current.delete(upid);
        setTrackedTasks((prev) => prev.filter((t) => t.upid !== upid));
      }, delayMs);
      dismissTimersRef.current.set(upid, timer);
    },
    []
  );

  const trackTask = useCallback(
    (clusterId: string, node: string, upid: unknown, label: string) => {
      if (typeof upid !== 'string' || !upid.startsWith('UPID:')) return;
      setTrackedTasks((prev) => {
        if (prev.some((t) => t.upid === upid)) return prev;
        return [
          ...prev.slice(-4),
          { upid, clusterId, node, label, state: 'running', startedAt: Date.now() },
        ];
      });
    },
    []
  );

  const openTaskLog = useCallback((node: string, upid: string) => {
    setFocusedTask({ node, upid });
    setDrawerOpen(true);
  }, []);

  const clearFocusedTask = useCallback(() => {
    setFocusedTask(null);
  }, []);

  const hasRunning = trackedTasks.some((t) => t.state === 'running');
  const tasksRef = useRef(trackedTasks);
  tasksRef.current = trackedTasks;

  useEffect(() => {
    if (!hasRunning) return;
    let active = true;

    const poll = async () => {
      const running = tasksRef.current.filter((t) => t.state === 'running');
      if (running.length === 0) return;

      let anyFinished = false;
      const updates = new Map<string, { state: 'ok' | 'error'; exitStatus: string }>();

      await Promise.all(
        running.map(async (task) => {
          try {
            const st = await pveGet<{ status?: string; exitstatus?: string }>(
              task.clusterId,
              `/nodes/${encodeURIComponent(task.node)}/tasks/${encodeURIComponent(task.upid)}/status`
            );
            if (st?.status === 'stopped') {
              const exit = st.exitstatus || 'OK';
              const ok = exit === 'OK';
              updates.set(task.upid, { state: ok ? 'ok' : 'error', exitStatus: exit });
              anyFinished = true;
            }
          } catch {
            // Keep polling briefly on transient errors
          }
        })
      );

      if (!active || updates.size === 0) return;

      setTrackedTasks((prev) =>
        prev.map((t) => {
          const upd = updates.get(t.upid);
          if (!upd) return t;
          if (upd.state === 'ok') {
            scheduleAutoDismiss(t.upid, 8000);
          }
          return { ...t, state: upd.state, exitStatus: upd.exitStatus };
        })
      );

      if (anyFinished) {
        void refreshResources();
      }
    };

    const timer = setInterval(() => {
      if (document.hidden) return;
      void poll();
    }, 2000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [hasRunning, refreshResources, scheduleAutoDismiss]);

  useEffect(() => {
    const timers = dismissTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  return (
    <TaskTrackerContext.Provider
      value={{
        trackedTasks,
        drawerOpen,
        setDrawerOpen,
        focusedTask,
        clearFocusedTask,
        trackTask,
        dismissTask,
        openTaskLog,
      }}
    >
      {children}

      {trackedTasks.length > 0 && (
        <div className="fixed bottom-4 left-4 z-40 flex flex-col gap-2 w-80 max-w-[calc(100vw-2rem)]">
          {trackedTasks.map((task) => (
            <div
              key={task.upid}
              className="flex items-start gap-2.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 shadow-xl backdrop-blur"
            >
              {task.state === 'running' ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--accent)] mt-0.5" />
              ) : task.state === 'ok' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400 mt-0.5" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0 text-red-400 mt-0.5" />
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                  {task.label}
                </div>
                <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                  <span>{task.node}</span>
                  <span>·</span>
                  <span>
                    {task.state === 'running'
                      ? 'In progress...'
                      : task.state === 'ok'
                        ? 'Completed'
                        : task.exitStatus || 'Failed'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => openTaskLog(task.node, task.upid)}
                  className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                >
                  <FileText className="h-3 w-3" /> View Log
                </button>
              </div>
              <button
                type="button"
                onClick={() => dismissTask(task.upid)}
                className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                aria-label="Dismiss task notification"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </TaskTrackerContext.Provider>
  );
}

export function useTaskTracker() {
  const ctx = useContext(TaskTrackerContext);
  if (!ctx) throw new Error('useTaskTracker must be used within TaskTrackerProvider');
  return ctx;
}
