import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Loader2,
  Package,
  RefreshCw,
  RotateCcw,
  Send,
  Terminal,
  XCircle,
} from 'lucide-react';
import { apiFetch, pveGet, pveMutate } from '../../lib/api';
import { Badge, Button, Switch, useToast } from '../ui';

type UpgradeStage =
  | 'connecting'
  | 'analyzing'
  | 'confirm'
  | 'downloading'
  | 'installing'
  | 'action_required'
  | 'stale_cache'
  | 'complete'
  | 'aborted'
  | 'error';

interface AptSummary {
  upgraded?: number;
  newlyInstalled?: number;
  removed?: number;
  notUpgraded?: number;
  downloadSize?: string;
  diskDelta?: string;
}

const ANSI_REGEX = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

function stripAnsi(input: string): string {
  return input.replace(ANSI_REGEX, '');
}

const STEPS = [
  { id: 'connect', label: 'Prepare' },
  { id: 'confirm', label: 'Confirm' },
  { id: 'install', label: 'Install' },
  { id: 'done', label: 'Complete' },
] as const;

function stageToStepIndex(stage: UpgradeStage): number {
  switch (stage) {
    case 'connecting':
    case 'analyzing':
    case 'stale_cache':
      return 0;
    case 'confirm':
      return 1;
    case 'downloading':
    case 'installing':
    case 'action_required':
      return 2;
    case 'complete':
      return 3;
    case 'aborted':
    case 'error':
      return -1;
  }
}

export function NodeUpgradePanel({
  clusterId,
  node,
  expectedCount,
  hasPamAuth,
  onComplete,
  onRequestReboot,
  onClose,
}: {
  clusterId: string;
  node: string;
  expectedCount: number;
  hasPamAuth: boolean;
  onComplete: () => void;
  onRequestReboot: () => void;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const wsRef = useRef<WebSocket | null>(null);
  const runIdRef = useRef(0);
  const finishedRef = useRef(false);
  const logContainerRef = useRef<HTMLPreElement | null>(null);
  const rawBufferRef = useRef('');
  const processedUnitsRef = useRef(0);
  const expectedCountRef = useRef(expectedCount);
  const totalExpectedRef = useRef(Math.max(1, expectedCount));
  const autoConfirmRef = useRef(false);
  const onCompleteRef = useRef(onComplete);
  const stageRef = useRef<UpgradeStage>('connecting');

  const [stage, setStage] = useState<UpgradeStage>('connecting');
  const [statusMessage, setStatusMessage] = useState('Connecting to Proxmox node...');
  const [currentAction, setCurrentAction] = useState('');
  const [progress, setProgress] = useState(5);
  const [summary, setSummary] = useState<AptSummary>({});
  const [rebootRecommended, setRebootRecommended] = useState(false);
  const [loginPromptDetected, setLoginPromptDetected] = useState(false);
  const [conffilePrompt, setConffilePrompt] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [autoConfirm, setAutoConfirm] = useState(false);
  const [showLogs, setShowLogs] = useState(false);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [manualInput, setManualInput] = useState('');
  const [refreshingCache, setRefreshingCache] = useState(false);

  autoConfirmRef.current = autoConfirm;
  expectedCountRef.current = expectedCount;
  onCompleteRef.current = onComplete;

  const updateStage = useCallback((next: UpgradeStage | ((prev: UpgradeStage) => UpgradeStage)) => {
    const resolved = typeof next === 'function' ? next(stageRef.current) : next;
    stageRef.current = resolved;
    setStage(resolved);
  }, []);

  const closeSocket = useCallback(() => {
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
  }, []);

  const sendInput = useCallback((data: string): boolean => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'input', data }));
      return true;
    }
    return false;
  }, []);

  const appendLogLines = useCallback((newLines: string[]) => {
    if (newLines.length === 0) return;
    setLogLines((prev) => {
      const merged = [...prev, ...newLines];
      return merged.length > 600 ? merged.slice(-600) : merged;
    });
  }, []);

  const processLine = useCallback(
    (line: string, fullTail: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;

      // Detect login prompt (missing PAM auth)
      if (/login:\s*$/i.test(trimmed) || /^Password:\s*$/i.test(trimmed)) {
        setLoginPromptDetected(true);
        updateStage('action_required');
        setStatusMessage('Proxmox requested an OS root login');
        setShowLogs(true);
        return;
      }

      // Detect stale APT database (> 3 days old)
      if (/Your package database is out of date/i.test(trimmed)) {
        finishedRef.current = true;
        updateStage('stale_cache');
        setStatusMessage('APT package index is out of date');
        setProgress(0);
        closeSocket();
        return;
      }

      // Parse APT summary counts
      const summaryMatch =
        /(\d+)\s+upgraded,\s+(\d+)\s+newly installed,\s+(\d+)\s+to remove(?:\s+and\s+(\d+)\s+not upgraded)?/i.exec(
          trimmed
        );
      if (summaryMatch) {
        const upgraded = Number(summaryMatch[1]);
        const newlyInstalled = Number(summaryMatch[2]);
        const removed = Number(summaryMatch[3]);
        const notUpgraded = summaryMatch[4] ? Number(summaryMatch[4]) : 0;
        const totalOps = Math.max(1, (upgraded + newlyInstalled + removed) * 2);
        totalExpectedRef.current = totalOps;
        setSummary((prev) => ({ ...prev, upgraded, newlyInstalled, removed, notUpgraded }));
        if (upgraded === 0 && newlyInstalled === 0 && removed === 0) {
          setStatusMessage('No packages need upgrading');
        }
      }

      const downloadMatch = /Need to get\s+(.+?)\s+of archives/i.exec(trimmed);
      if (downloadMatch) {
        setSummary((prev) => ({ ...prev, downloadSize: downloadMatch[1] }));
      }

      const diskMatch = /After this operation,\s+(.+?)\s+(?:of additional disk space|disk space)/i.exec(
        trimmed
      );
      if (diskMatch) {
        setSummary((prev) => ({ ...prev, diskDelta: diskMatch[1] }));
      }

      // Detect APT confirmation prompt
      if (/Do you want to continue\?\s*\[[YyNn/]+\]/i.test(trimmed)) {
        if (autoConfirmRef.current) {
          updateStage('downloading');
          setStatusMessage('Auto-confirmed — starting package upgrade...');
          setProgress(20);
          sendInput('Y\n');
        } else {
          updateStage('confirm');
          setStatusMessage('Review summary and confirm to start upgrading');
          setProgress(18);
        }
        return;
      }

      // Detect dpkg configuration file / interactive prompt
      if (
        /Configuration file ['`"].+['`"]/i.test(trimmed) ||
        /What would you like to do about it\?/i.test(trimmed) ||
        /\(Y\/I\/N\/O\/D\/Z\)/i.test(trimmed) ||
        /default=N/i.test(trimmed)
      ) {
        setConffilePrompt(trimmed);
        updateStage('action_required');
        setStatusMessage('Package configuration prompt requires your choice');
        setShowLogs(true);
        return;
      }

      // Detect download progress
      if (/^Get:\d+\s+/i.test(trimmed)) {
        updateStage((prev) => (prev === 'action_required' ? prev : 'downloading'));
        setStatusMessage('Downloading packages...');
        const pkgLabel = trimmed.replace(/^Get:\d+\s+\S+\s+/i, '').slice(0, 72);
        setCurrentAction(pkgLabel);
        setProgress((p) => Math.min(45, Math.max(22, p + 2)));
        return;
      }

      if (/^Fetched\s+/i.test(trimmed)) {
        updateStage('installing');
        setStatusMessage('Installing packages...');
        setCurrentAction(trimmed);
        setProgress((p) => Math.max(p, 48));
        return;
      }

      // APT explicit Progress: [ 64%]
      const pctMatch = /Progress:\s*\[\s*(\d+)%\]/i.exec(trimmed);
      if (pctMatch) {
        const pct = Number(pctMatch[1]);
        if (Number.isFinite(pct)) {
          updateStage('installing');
          setProgress(Math.max(45, Math.min(98, Math.round(45 + pct * 0.53))));
        }
        return;
      }

      // Unpacking / Setting up / Removing / Triggers
      if (
        /^(Preparing to unpack|Unpacking|Setting up|Removing|Processing triggers for)\s+/i.test(
          trimmed
        )
      ) {
        updateStage('installing');
        setStatusMessage('Installing packages...');
        setCurrentAction(trimmed.slice(0, 84));
        processedUnitsRef.current += 1;
        const estimated = Math.min(
          96,
          Math.round(48 + (processedUnitsRef.current / totalExpectedRef.current) * 46)
        );
        setProgress((p) => Math.max(p, estimated));
        return;
      }

      // Detect kernel reboot recommendation
      if (/kernel update|Please consider rebooting/i.test(trimmed)) {
        setRebootRecommended(true);
      }

      // Detect user abort
      if (/^Abort\.$/i.test(trimmed)) {
        finishedRef.current = true;
        updateStage('aborted');
        setStatusMessage('Upgrade cancelled by user');
        setCurrentAction('');
        closeSocket();
        return;
      }

      // Detect completion
      if (
        /Your System is up-to-date/i.test(trimmed) ||
        /System not fully up to date/i.test(trimmed)
      ) {
        if (
          stageRef.current === 'aborted' ||
          stageRef.current === 'stale_cache' ||
          stageRef.current === 'error'
        ) {
          return;
        }
        updateStage('complete');
        setProgress(100);
        setCurrentAction('');
        setStatusMessage(
          /Your System is up-to-date/i.test(trimmed)
            ? `All packages on ${node} are up to date`
            : trimmed
        );
        return;
      }

      // Proxmox prints "starting shell" right at the end of pveupgrade --shell
      if (/^starting shell$/i.test(trimmed)) {
        if (!finishedRef.current) {
          finishedRef.current = true;
          const prev = stageRef.current;
          const endedWithFailure =
            prev === 'aborted' || prev === 'stale_cache' || prev === 'error';
          if (!endedWithFailure) {
            updateStage('complete');
            setProgress(100);
            setCurrentAction('');
            if (/kernel update|consider rebooting/i.test(fullTail)) {
              setRebootRecommended(true);
            }
          }
          closeSocket();
          if (!endedWithFailure) {
            onCompleteRef.current();
          }
        }
        return;
      }

      // APT fatal error lines
      if (/^E:\s+/i.test(trimmed)) {
        setErrorMsg(trimmed);
        updateStage('error');
        setStatusMessage('APT encountered an error');
        setShowLogs(true);
      }
    },
    [closeSocket, node, sendInput, updateStage]
  );

  const startUpgrade = useCallback(async () => {
    const myRunId = ++runIdRef.current;
    closeSocket();
    finishedRef.current = false;
    rawBufferRef.current = '';
    processedUnitsRef.current = 0;
    totalExpectedRef.current = Math.max(1, expectedCountRef.current * 2);

    updateStage('connecting');
    setStatusMessage(`Connecting to ${node}...`);
    setCurrentAction('');
    setProgress(8);
    setSummary({});
    setRebootRecommended(false);
    setLoginPromptDetected(false);
    setConffilePrompt(null);
    setErrorMsg(null);
    setLogLines([]);

    try {
      const res = await apiFetch<{ sessionId: string }>(
        `/api/pve/${encodeURIComponent(clusterId)}/console/term`,
        {
          method: 'POST',
          body: JSON.stringify({ node, type: 'node', cmd: 'upgrade' }),
        }
      );

      if (runIdRef.current !== myRunId) return;

      updateStage('analyzing');
      setStatusMessage('Calculating package upgrades...');
      setProgress(14);

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/api/ws/term?session=${encodeURIComponent(
        res.sessionId
      )}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      let fullOutputTail = '';

      ws.onopen = () => {
        if (runIdRef.current !== myRunId) return;
        ws.send(JSON.stringify({ type: 'resize', cols: 120, rows: 36 }));
      };

      const handleChunk = (chunk: string) => {
        if (runIdRef.current !== myRunId) return;
        const clean = stripAnsi(chunk);
        fullOutputTail = (fullOutputTail + clean).slice(-4000);
        rawBufferRef.current += clean;

        // Split on newlines, keeping any trailing partial prompt in the buffer
        const parts = rawBufferRef.current.split(/\r?\n/);
        const trailing = parts.pop() ?? '';
        rawBufferRef.current = trailing;

        const completedLines = parts
          .map((l) => l.split('\r').pop() ?? '')
          .filter((l) => l.trim().length > 0);

        if (completedLines.length > 0) {
          appendLogLines(completedLines);
          for (const line of completedLines) {
            processLine(line, fullOutputTail);
          }
        }

        // Also inspect the trailing non-newline prompt buffer for interactive prompts
        const cleanTrailing = trailing.split('\r').pop() ?? '';
        if (
          /Do you want to continue\?\s*\[[YyNn/]+\]\s*$/i.test(cleanTrailing) ||
          /login:\s*$/i.test(cleanTrailing) ||
          /^Password:\s*$/i.test(cleanTrailing) ||
          /\(Y\/I\/N\/O\/D\/Z\)/i.test(cleanTrailing) ||
          /default=N\)\s*\?\s*$/i.test(cleanTrailing) ||
          /Progress:\s*\[\s*\d+%\]/i.test(cleanTrailing)
        ) {
          processLine(cleanTrailing, fullOutputTail);
          if (!/Progress:\s*\[\s*\d+%\]/i.test(cleanTrailing)) {
            appendLogLines([cleanTrailing]);
            rawBufferRef.current = '';
          }
        }
      };

      ws.onmessage = (evt) => {
        if (typeof evt.data === 'string') {
          handleChunk(evt.data);
        } else if (evt.data instanceof Blob) {
          void evt.data.text().then(handleChunk);
        }
      };

      ws.onerror = () => {
        if (runIdRef.current !== myRunId || finishedRef.current) return;
        updateStage('error');
        setErrorMsg('Lost WebSocket connection to Proxmox upgrade session');
        setStatusMessage('Connection error');
        setShowLogs(true);
      };

      ws.onclose = () => {
        if (runIdRef.current !== myRunId || finishedRef.current) return;
        finishedRef.current = true;
        const currentStage = stageRef.current;
        if (
          currentStage === 'complete' ||
          currentStage === 'installing' ||
          currentStage === 'downloading'
        ) {
          updateStage('complete');
          setProgress(100);
          setCurrentAction('');
          onCompleteRef.current();
        } else if (
          currentStage !== 'aborted' &&
          currentStage !== 'stale_cache' &&
          currentStage !== 'error'
        ) {
          updateStage('error');
          setErrorMsg('Upgrade terminal connection closed unexpectedly');
          setStatusMessage('Connection closed');
          setShowLogs(true);
        }
      };
    } catch (err) {
      if (runIdRef.current !== myRunId) return;
      updateStage('error');
      setErrorMsg(err instanceof Error ? err.message : 'Failed to start node upgrade');
      setStatusMessage('Upgrade could not start');
    }
  }, [appendLogLines, closeSocket, clusterId, node, processLine, updateStage]);

  useEffect(() => {
    void startUpgrade();
    return () => {
      runIdRef.current += 1;
      closeSocket();
    };
  }, [startUpgrade, closeSocket]);

  useEffect(() => {
    if (showLogs && logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [logLines, showLogs]);

  const handleRefreshCacheAndRetry = async () => {
    setRefreshingCache(true);
    setStatusMessage('Refreshing APT package index...');
    try {
      const upid = await pveMutate<string>(
        clusterId,
        'POST',
        `/nodes/${encodeURIComponent(node)}/apt/update`,
        {}
      );
      if (typeof upid === 'string' && upid.startsWith('UPID:')) {
        for (let i = 0; i < 30; i++) {
          await new Promise((r) => setTimeout(r, 1500));
          const st = await pveGet<{ status?: string }>(
            clusterId,
            `/nodes/${encodeURIComponent(node)}/tasks/${encodeURIComponent(upid)}/status`
          ).catch(() => null);
          if (st?.status === 'stopped') break;
        }
      }
      toast('APT package index refreshed', 'success');
      void startUpgrade();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to refresh APT index', 'error');
    } finally {
      setRefreshingCache(false);
    }
  };

  const handleConfirmInstall = () => {
    if (stageRef.current !== 'confirm') return;
    if (!sendInput('Y\n')) {
      finishedRef.current = true;
      updateStage('error');
      setErrorMsg('Upgrade terminal connection is no longer open');
      setStatusMessage('Connection lost');
      setShowLogs(true);
      return;
    }
    updateStage('downloading');
    setStatusMessage('Downloading packages...');
    setProgress(22);
  };

  const handleAbort = () => {
    const myRunId = runIdRef.current;
    sendInput('n\n');
    setTimeout(() => {
      if (runIdRef.current === myRunId && !finishedRef.current) {
        finishedRef.current = true;
        updateStage('aborted');
        setStatusMessage('Upgrade cancelled');
        closeSocket();
      }
    }, 800);
  };

  const handleSendManual = (e: React.FormEvent) => {
    e.preventDefault();
    sendInput(`${manualInput}\n`);
    appendLogLines([`> ${manualInput}`]);
    setManualInput('');
    if (stage === 'action_required') {
      setConffilePrompt(null);
      updateStage('installing');
      setStatusMessage('Continuing installation...');
    }
  };

  const activeStep = stageToStepIndex(stage);
  const isRunning =
    stage === 'connecting' ||
    stage === 'analyzing' ||
    stage === 'downloading' ||
    stage === 'installing';

  const handleOpenRawShell = () => {
    const url = `/console/${encodeURIComponent(clusterId)}/${encodeURIComponent(node)}/node?mode=term&cmd=upgrade`;
    window.open(url, `vex-upgrade-${node}`, 'width=1180,height=760,resizable=yes');
  };

  return (
    <div className="space-y-4">
      {/* Stepper */}
      <div className="grid grid-cols-4 gap-2">
        {STEPS.map((s, idx) => {
          const done = stage === 'complete' || (activeStep > idx && activeStep !== -1);
          const active = activeStep === idx && stage !== 'complete';
          return (
            <div
              key={s.id}
              className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs transition-colors ${
                done
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-app)] text-[var(--text-muted)]'
              }`}
            >
              {done ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              ) : active && isRunning ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
              ) : (
                <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-current text-[10px]">
                  {idx + 1}
                </span>
              )}
              <span className="truncate">{s.label}</span>
            </div>
          );
        })}
      </div>

      {/* Status + Progress Bar */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            {stage === 'complete' ? (
              <CheckCircle2 className="h-5 w-5 text-emerald-400 shrink-0" />
            ) : stage === 'error' || stage === 'aborted' ? (
              <XCircle className="h-5 w-5 text-red-400 shrink-0" />
            ) : stage === 'action_required' || stage === 'stale_cache' ? (
              <AlertTriangle className="h-5 w-5 text-amber-400 shrink-0" />
            ) : stage === 'confirm' ? (
              <Package className="h-5 w-5 text-[var(--accent)] shrink-0" />
            ) : (
              <Loader2 className="h-5 w-5 animate-spin text-[var(--accent)] shrink-0" />
            )}
            <div className="min-w-0">
              <div className="text-sm font-semibold text-[var(--text-primary)]">
                {statusMessage}
              </div>
              {currentAction && (
                <div className="text-xs font-mono-code text-[var(--text-muted)] truncate">
                  {currentAction}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Badge
              tone={
                stage === 'complete'
                  ? 'success'
                  : stage === 'error' || stage === 'aborted'
                    ? 'danger'
                    : stage === 'action_required' || stage === 'confirm' || stage === 'stale_cache'
                      ? 'warning'
                      : 'accent'
              }
            >
              {stage === 'complete'
                ? 'Up to Date'
                : stage === 'confirm'
                  ? 'Awaiting Confirmation'
                  : stage === 'action_required'
                    ? 'Action Required'
                    : stage === 'stale_cache'
                      ? 'Refresh Needed'
                      : stage === 'aborted'
                        ? 'Cancelled'
                        : stage === 'error'
                          ? 'Failed'
                          : `${progress}%`}
            </Badge>
          </div>
        </div>

        {/* Visual Progress Bar */}
        <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              stage === 'complete'
                ? 'bg-emerald-400'
                : stage === 'error' || stage === 'aborted'
                  ? 'bg-red-500'
                  : stage === 'action_required' || stage === 'stale_cache'
                    ? 'bg-amber-400'
                    : 'bg-[var(--accent)]'
            }`}
            style={{ width: `${Math.max(4, Math.min(100, progress))}%` }}
          />
        </div>

        {/* APT Summary Stats */}
        {(summary.upgraded !== undefined || summary.downloadSize || summary.diskDelta) && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
            {summary.upgraded !== undefined && (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  Upgraded
                </div>
                <div className="text-sm font-bold text-[var(--text-primary)]">
                  {summary.upgraded}
                </div>
              </div>
            )}
            {summary.newlyInstalled !== undefined && (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  New / Removed
                </div>
                <div className="text-sm font-bold text-[var(--text-primary)]">
                  +{summary.newlyInstalled} / -{summary.removed ?? 0}
                </div>
              </div>
            )}
            {summary.downloadSize && (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  Download
                </div>
                <div className="text-sm font-bold text-[var(--text-primary)]">
                  {summary.downloadSize}
                </div>
              </div>
            )}
            {summary.diskDelta && (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  Disk Change
                </div>
                <div className="text-sm font-bold text-[var(--text-primary)]">
                  {summary.diskDelta}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Confirmation Banner */}
      {stage === 'confirm' && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] p-3.5">
          <div className="text-xs text-[var(--text-primary)]">
            APT is ready to download and install the pending updates on{' '}
            <code className="font-mono-code font-semibold">{node}</code>.
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" onClick={handleAbort}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" onClick={handleConfirmInstall}>
              <Download className="h-3.5 w-3.5" /> Confirm &amp; Install
            </Button>
          </div>
        </div>
      )}

      {/* Stale APT Cache Banner */}
      {stage === 'stale_cache' && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5">
          <div className="text-xs text-amber-200">
            Proxmox requires a fresh APT index before running upgrades. Refresh the package list now
            and retry automatically?
          </div>
          <Button
            size="sm"
            variant="primary"
            loading={refreshingCache}
            onClick={() => void handleRefreshCacheAndRetry()}
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh APT &amp; Retry
          </Button>
        </div>
      )}

      {/* Missing PAM Login Banner */}
      {loginPromptDetected && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-200 space-y-2">
          <div className="font-semibold">Proxmox requested interactive root login</div>
          <p>
            {hasPamAuth
              ? 'The stored PAM credentials were not accepted for passwordless pveupgrade. Verify your PAM password in Settings → Edit Cluster.'
              : 'Configure optional Proxmox root@pam credentials in Settings → Edit Cluster for seamless, passwordless one-click upgrades.'}
          </p>
          <Link to="/settings" onClick={onClose} className="inline-block underline font-semibold text-white">
            Open Cluster Settings →
          </Link>
        </div>
      )}

      {/* dpkg Configuration File Prompt */}
      {conffilePrompt && stage === 'action_required' && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 space-y-2.5 text-xs">
          <div className="font-semibold text-amber-200">
            Package configuration conflict detected
          </div>
          <div className="font-mono-code text-[11px] text-amber-100">{conffilePrompt}</div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                setConffilePrompt(null);
                updateStage('installing');
                sendInput('N\n');
              }}
            >
              Keep Current Config (N)
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setConffilePrompt(null);
                updateStage('installing');
                sendInput('Y\n');
              }}
            >
              Install Maintainer Config (Y)
            </Button>
            <Button size="sm" onClick={() => sendInput('D\n')}>
              Show Diff (D)
            </Button>
          </div>
        </div>
      )}

      {/* Kernel Update Reboot Banner */}
      {stage === 'complete' && rebootRecommended && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5">
          <div className="text-xs text-amber-200">
            <strong className="text-amber-100">Kernel update installed.</strong> Reboot{' '}
            <code className="font-mono-code">{node}</code> when convenient to boot into the new
            kernel.
          </div>
          <Button size="sm" variant="primary" onClick={onRequestReboot}>
            <RotateCcw className="h-3.5 w-3.5" /> Reboot Node
          </Button>
        </div>
      )}

      {/* Error Box */}
      {errorMsg && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300 font-mono-code">
          {errorMsg}
        </div>
      )}

      {/* Collapsible Detailed Log & Optional Input */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
        <button
          type="button"
          onClick={() => setShowLogs((v) => !v)}
          className="flex w-full items-center justify-between px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <span className="inline-flex items-center gap-2">
            <Terminal className="h-3.5 w-3.5" />
            Detailed Output ({logLines.length} lines)
          </span>
          {showLogs ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>

        {showLogs && (
          <div className="border-t border-[var(--border-subtle)] bg-black/60 p-3 space-y-2">
            <pre
              ref={logContainerRef}
              className="h-56 overflow-y-auto text-[11px] leading-relaxed font-mono-code text-zinc-200 whitespace-pre-wrap"
            >
              {logLines.length > 0 ? logLines.join('\n') : 'Waiting for output...'}
            </pre>
            {stage !== 'complete' && stage !== 'aborted' && stage !== 'stale_cache' && (
              <form onSubmit={handleSendManual} className="flex gap-2">
                <input
                  value={manualInput}
                  onChange={(e) => setManualInput(e.target.value)}
                  placeholder="Send input to upgrade prompt (e.g. Y, N)..."
                  className="h-8 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] px-2.5 text-xs font-mono-code text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                />
                <Button size="sm" type="submit">
                  <Send className="h-3 w-3" /> Send
                </Button>
              </form>
            )}
          </div>
        )}
      </div>

      {/* Footer Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex items-center gap-3">
          {stage === 'connecting' || stage === 'analyzing' ? (
            <Switch
              checked={autoConfirm}
              onChange={setAutoConfirm}
              label="Auto-confirm prompt"
            />
          ) : (
            <button
              type="button"
              onClick={handleOpenRawShell}
              className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <ExternalLink className="h-3 w-3" /> Open Raw Shell
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          {(stage === 'error' || stage === 'aborted') && (
            <Button size="sm" onClick={() => void startUpgrade()}>
              <RefreshCw className="h-3.5 w-3.5" /> Retry
            </Button>
          )}
          <Button
            size="sm"
            variant={stage === 'complete' ? 'primary' : 'secondary'}
            onClick={onClose}
          >
            {stage === 'complete' ? 'Done' : 'Close'}
          </Button>
        </div>
      </div>
    </div>
  );
}
