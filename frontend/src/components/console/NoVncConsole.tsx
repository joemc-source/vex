import React, { useCallback, useEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc';
import { Maximize2, RefreshCw, Keyboard, Clipboard, ExternalLink } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { Badge, Button, Modal, useToast } from '../ui';

export function NoVncConsole({
  clusterId,
  node,
  guestType,
  vmid,
  fullViewport = false,
}: {
  clusterId: string;
  node: string;
  guestType: 'qemu' | 'lxc';
  vmid: number;
  fullViewport?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const rfbRef = useRef<RFB | null>(null);
  const connectIdRef = useRef(0);
  const [status, setStatus] = useState<'connecting' | 'connected' | 'disconnected' | 'error'>('connecting');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [clipOpen, setClipOpen] = useState(false);
  const [clipText, setClipText] = useState('');
  const { toast } = useToast();

  const disconnectRfb = useCallback(() => {
    const rfb = rfbRef.current;
    rfbRef.current = null;
    if (rfb) {
      try {
        rfb.disconnect();
      } catch {
        // ignore
      }
    }
  }, []);

  const connect = useCallback(async () => {
    const myId = ++connectIdRef.current;
    disconnectRfb();

    if (!containerRef.current) return;
    containerRef.current.innerHTML = '';
    setStatus('connecting');
    setErrorMsg(null);

    try {
      const res = await apiFetch<{ sessionId: string; ticket: string }>(
        `/api/pve/${encodeURIComponent(clusterId)}/console/vnc`,
        {
          method: 'POST',
          body: JSON.stringify({ node, type: guestType, vmid }),
        }
      );

      if (connectIdRef.current !== myId || !containerRef.current) return;
      containerRef.current.innerHTML = '';
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/api/ws/vnc?session=${encodeURIComponent(res.sessionId)}`;

      const rfb = new RFB(containerRef.current, wsUrl, {
        credentials: { password: res.ticket },
        shared: true,
      });

      rfb.scaleViewport = true;
      rfb.resizeSession = true;
      rfb.focusOnClick = true;

      rfb.addEventListener('connect', () => {
        if (connectIdRef.current !== myId) return;
        setStatus('connected');
      });
      rfb.addEventListener('disconnect', (e) => {
        if (rfbRef.current === rfb) {
          rfbRef.current = null;
        }
        if (connectIdRef.current !== myId) return;
        const detail = (e as unknown as { detail?: { clean?: boolean } })?.detail;
        setStatus(detail?.clean === false ? 'error' : 'disconnected');
      });

      rfbRef.current = rfb;
    } catch (err) {
      if (connectIdRef.current !== myId) return;
      setStatus('error');
      setErrorMsg(err instanceof Error ? err.message : 'Failed to connect VNC');
    }
  }, [clusterId, node, guestType, vmid, disconnectRfb]);

  useEffect(() => {
    void connect();
    return () => {
      connectIdRef.current += 1;
      disconnectRfb();
    };
  }, [connect, disconnectRfb]);

  const handleFullscreen = () => {
    containerRef.current?.requestFullscreen?.().catch(() => {});
  };

  const handlePopOut = () => {
    const url = `/console/${encodeURIComponent(clusterId)}/${encodeURIComponent(node)}/${guestType}/${vmid}?mode=novnc`;
    window.open(url, `vex-console-${node}-${guestType}-${vmid}`, 'width=1280,height=820,resizable=yes');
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
            noVNC: {status}
          </Badge>
          {errorMsg && <span className="text-xs text-red-400">{errorMsg}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" onClick={() => rfbRef.current?.sendCtrlAltDel()}>
            <Keyboard className="h-3.5 w-3.5" /> Ctrl+Alt+Del
          </Button>
          <Button size="sm" onClick={() => setClipOpen(true)}>
            <Clipboard className="h-3.5 w-3.5" /> Clipboard
          </Button>
          <Button size="sm" onClick={() => void connect()}>
            <RefreshCw className="h-3.5 w-3.5" /> Reconnect
          </Button>
          {!fullViewport && (
            <Button size="sm" onClick={handlePopOut}>
              <ExternalLink className="h-3.5 w-3.5" /> Pop Out
            </Button>
          )}
          <Button size="sm" onClick={handleFullscreen}>
            <Maximize2 className="h-3.5 w-3.5" /> Fullscreen
          </Button>
        </div>
      </div>

      <div
        ref={containerRef}
        className={
          fullViewport
            ? 'flex-1 min-h-0 w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-black'
            : 'h-[580px] w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-black'
        }
      />

      <Modal open={clipOpen} onClose={() => setClipOpen(false)} title="Send Clipboard Text">
        <textarea
          value={clipText}
          onChange={(e) => setClipText(e.target.value)}
          rows={5}
          placeholder="Paste text to send to the guest clipboard..."
          className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3 text-sm text-[var(--text-primary)] font-mono-code focus:outline-none focus:border-[var(--accent)]"
        />
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setClipOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              rfbRef.current?.clipboardPasteFrom(clipText);
              toast('Clipboard sent to console', 'success');
              setClipOpen(false);
            }}
          >
            Send to Guest
          </Button>
        </div>
      </Modal>
    </div>
  );
}
