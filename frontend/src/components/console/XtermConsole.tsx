import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { ExternalLink, Maximize2, RefreshCw } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { Badge, Button } from '../ui';

export function XtermConsole({
  clusterId,
  node,
  guestType,
  vmid,
  cmd,
  fullViewport = false,
}: {
  clusterId: string;
  node: string;
  guestType: 'node' | 'qemu' | 'lxc';
  vmid?: number;
  cmd?: 'login' | 'upgrade';
  fullViewport?: boolean;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const connectIdRef = useRef(0);
  const [status, setStatus] = useState<'connecting' | 'connected' | 'disconnected' | 'error'>('connecting');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const cleanup = useCallback(() => {
    if (observerRef.current) {
      observerRef.current.disconnect();
      observerRef.current = null;
    }
    if (wsRef.current) {
      wsRef.current.onopen = null;
      wsRef.current.onmessage = null;
      wsRef.current.onerror = null;
      wsRef.current.onclose = null;
      wsRef.current.close();
      wsRef.current = null;
    }
    if (termRef.current) {
      termRef.current.dispose();
      termRef.current = null;
    }
  }, []);

  const connect = useCallback(async () => {
    const myId = ++connectIdRef.current;
    cleanup();
    if (!hostRef.current) return;

    setStatus('connecting');
    setErrorMsg(null);

    try {
      const res = await apiFetch<{ sessionId: string }>(
        `/api/pve/${encodeURIComponent(clusterId)}/console/term`,
        {
          method: 'POST',
          body: JSON.stringify({
            node,
            type: guestType,
            vmid,
            ...(cmd ? { cmd } : {}),
          }),
        }
      );

      if (connectIdRef.current !== myId || !hostRef.current) return;

      const term = new Terminal({
        cursorBlink: true,
        fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize: 13,
        theme: {
          background: '#090a0d',
          foreground: '#f3f4f6',
          cursor: '#f97316',
          selectionBackground: 'rgba(249, 115, 22, 0.3)',
        },
      });
      const fitAddon = new FitAddon();
      term.loadAddon(fitAddon);
      hostRef.current.innerHTML = '';
      term.open(hostRef.current);
      fitAddon.fit();
      termRef.current = term;

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/api/ws/term?session=${encodeURIComponent(res.sessionId)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (connectIdRef.current !== myId) return;
        setStatus('connected');
        fitAddon.fit();
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        term.focus();
      };

      ws.onmessage = (evt) => {
        if (connectIdRef.current !== myId) return;
        if (typeof evt.data === 'string') {
          term.write(evt.data);
        } else if (evt.data instanceof Blob) {
          void evt.data.text().then((t) => {
            if (connectIdRef.current === myId) {
              term.write(t);
            }
          });
        }
      };

      ws.onerror = () => {
        if (connectIdRef.current !== myId) return;
        setStatus('error');
        setErrorMsg('WebSocket terminal connection error');
      };

      ws.onclose = () => {
        if (connectIdRef.current !== myId) return;
        setStatus((prev) => (prev === 'error' ? 'error' : 'disconnected'));
      };

      term.onData((data) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'input', data }));
        }
      });

      const observer = new ResizeObserver(() => {
        if (connectIdRef.current !== myId) return;
        try {
          fitAddon.fit();
        } catch {
          // ignore fit errors when container is hidden
        }
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
      });
      observer.observe(hostRef.current);
      observerRef.current = observer;
    } catch (err) {
      if (connectIdRef.current !== myId) return;
      cleanup();
      setStatus('error');
      setErrorMsg(err instanceof Error ? err.message : 'Failed to open terminal');
    }
  }, [clusterId, node, guestType, vmid, cmd, cleanup]);

  useEffect(() => {
    void connect();
    return () => {
      connectIdRef.current += 1;
      cleanup();
    };
  }, [connect, cleanup]);

  const handlePopOut = () => {
    const vmidPart = vmid !== undefined ? `/${vmid}` : '';
    const cmdPart = cmd ? `&cmd=${encodeURIComponent(cmd)}` : '';
    const url = `/console/${encodeURIComponent(clusterId)}/${encodeURIComponent(node)}/${guestType}${vmidPart}?mode=term${cmdPart}`;
    window.open(
      url,
      `vex-term-${node}-${guestType}-${vmid ?? (cmd || 'host')}`,
      'width=1180,height=760,resizable=yes'
    );
  };

  return (
    <div className={fullViewport ? 'flex h-full flex-col gap-2' : 'space-y-3'}>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 shrink-0">
        <div className="flex items-center gap-2">
          <Badge
            tone={
              status === 'connected'
                ? 'success'
                : status === 'connecting'
                  ? 'warning'
                  : 'danger'
            }
          >
            {cmd === 'upgrade' ? 'Upgrade' : 'Terminal'}: {status}
          </Badge>
          {errorMsg && <span className="text-xs text-red-400">{errorMsg}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" onClick={() => void connect()}>
            <RefreshCw className="h-3.5 w-3.5" /> Reconnect
          </Button>
          {!fullViewport && (
            <Button size="sm" onClick={handlePopOut}>
              <ExternalLink className="h-3.5 w-3.5" /> Pop Out
            </Button>
          )}
          <Button
            size="sm"
            onClick={() => hostRef.current?.requestFullscreen?.().catch(() => {})}
          >
            <Maximize2 className="h-3.5 w-3.5" /> Fullscreen
          </Button>
        </div>
      </div>

      <div
        ref={hostRef}
        className={
          fullViewport
            ? 'flex-1 min-h-0 w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[#090a0d] p-2'
            : 'h-[560px] w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[#090a0d] p-2'
        }
      />
    </div>
  );
}
