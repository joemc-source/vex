import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import WebSocket, { type RawData } from 'ws';
import type { AppConfig } from '../config.js';
import type { UserRole } from '../db/index.js';
import { authenticateRequest } from '../middleware/auth.js';
import { getClusterAuthHeader } from '../services/proxmox.js';
import { resolveCluster } from './clusters.js';

export interface ConsoleSession {
  id: string;
  userId: string;
  userRole: UserRole;
  clusterId: string;
  kind: 'vnc' | 'term';
  node: string;
  guestType: 'node' | 'qemu' | 'lxc';
  vmid?: number;
  port: number;
  ticket: string;
  user: string;
  pveAuthCookie?: string;
  expiresAt: number;
}

const MAX_PENDING_WS_FRAMES = 64;

function safeCloseCode(code: number): number {
  if (code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006 && code !== 1015) {
    return code;
  }
  return 1000;
}

export function isSameOriginWsRequest(
  request: FastifyRequest,
  trustForwardedHost = true
): boolean {
  const origin = request.headers.origin;
  if (!origin) return true; // Non-browser clients
  const forwardedHost = trustForwardedHost ? request.headers['x-forwarded-host'] : undefined;
  const rawForwarded = Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost;
  const firstForwardedHost = rawForwarded ? rawForwarded.split(',')[0].trim() : '';
  const expectedHost = (firstForwardedHost || request.headers.host || '').trim().toLowerCase();
  if (!expectedHost) return false;
  try {
    const parsedOrigin = new URL(origin);
    return parsedOrigin.host.toLowerCase() === expectedHost;
  } catch {
    return false;
  }
}

export class ConsoleSessionStore {
  private sessions = new Map<string, ConsoleSession>();

  create(data: Omit<ConsoleSession, 'id' | 'expiresAt'>): ConsoleSession {
    this.cleanup();
    const session: ConsoleSession = {
      ...data,
      id: crypto.randomUUID(),
      expiresAt: Date.now() + 60_000,
    };
    this.sessions.set(session.id, session);
    return session;
  }

  consume(id: string, userId: string, kind: 'vnc' | 'term'): ConsoleSession | null {
    this.cleanup();
    const session = this.sessions.get(id);
    if (!session) return null;
    if (session.userId !== userId || session.kind !== kind) return null;
    this.sessions.delete(id);
    if (session.expiresAt < Date.now()) return null;
    return session;
  }

  private cleanup() {
    const now = Date.now();
    for (const [id, session] of this.sessions.entries()) {
      if (session.expiresAt < now) {
        this.sessions.delete(id);
      }
    }
  }
}

export function registerConsoleRoutes(
  app: FastifyInstance,
  db: DatabaseSync,
  config: AppConfig,
  store: ConsoleSessionStore
) {
  app.get<{ Querystring: { session?: string } }>(
    '/api/ws/vnc',
    { websocket: true },
    (socket, request) => {
      if (!isSameOriginWsRequest(request, Boolean(config.trustProxy))) {
        socket.close(1008, 'Invalid origin');
        return;
      }

      const user = authenticateRequest(request, db, config);
      if (
        !user ||
        user.mustChangePassword ||
        (user.role !== 'admin' && user.role !== 'operator')
      ) {
        socket.close(1008, 'Unauthorized');
        return;
      }

      const sessionId = request.query?.session;
      if (!sessionId) {
        socket.close(1008, 'Missing session');
        return;
      }

      const session = store.consume(sessionId, user.id, 'vnc');
      if (!session) {
        socket.close(1008, 'Invalid or expired console session');
        return;
      }

      const cluster = resolveCluster(db, session.clusterId);
      if (!cluster) {
        socket.close(1011, 'Cluster not found');
        return;
      }

      const basePath =
        session.guestType === 'node'
          ? `/nodes/${encodeURIComponent(session.node)}`
          : `/nodes/${encodeURIComponent(session.node)}/${session.guestType}/${session.vmid}`;

      const wsUrl = `wss://${cluster.host}:${cluster.port}/api2/json${basePath}/vncwebsocket?port=${session.port}&vncticket=${encodeURIComponent(session.ticket)}`;

      let authHeader: string;
      try {
        authHeader = getClusterAuthHeader(cluster, config.secretKey, session.userRole);
      } catch (err) {
        socket.close(1011, err instanceof Error ? err.message : 'Cluster authentication error');
        return;
      }

      const pendingFrames: Array<{ data: RawData; isBinary: boolean }> = [];
      const upstream = new WebSocket(wsUrl, 'binary', {
        headers: {
          Authorization: authHeader,
        },
        rejectUnauthorized: cluster.verify_ssl === 1,
      });

      upstream.on('open', () => {
        for (const frame of pendingFrames) {
          if (upstream.readyState === WebSocket.OPEN) {
            upstream.send(frame.data, { binary: frame.isBinary });
          }
        }
        pendingFrames.length = 0;
      });

      upstream.on('message', (data, isBinary) => {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(data, { binary: isBinary });
        }
      });

      socket.on('message', (data, isBinary) => {
        if (upstream.readyState === WebSocket.OPEN) {
          upstream.send(data, { binary: isBinary });
        } else if (
          upstream.readyState === WebSocket.CONNECTING &&
          pendingFrames.length < MAX_PENDING_WS_FRAMES
        ) {
          pendingFrames.push({ data, isBinary });
        }
      });

      upstream.on('close', (code, reason) => {
        if (socket.readyState === WebSocket.OPEN) {
          socket.close(safeCloseCode(code), reason.toString());
        }
      });

      upstream.on('error', () => {
        if (socket.readyState === WebSocket.OPEN) {
          socket.close(1011, 'Upstream VNC connection failed');
        }
      });

      const closeUpstream = () => {
        pendingFrames.length = 0;
        if (upstream.readyState === WebSocket.OPEN) {
          upstream.close();
        } else if (upstream.readyState === WebSocket.CONNECTING) {
          upstream.terminate();
        }
      };

      socket.on('close', closeUpstream);
      socket.on('error', closeUpstream);
    }
  );

  app.get<{ Querystring: { session?: string } }>(
    '/api/ws/term',
    { websocket: true },
    (socket, request) => {
      if (!isSameOriginWsRequest(request, Boolean(config.trustProxy))) {
        socket.close(1008, 'Invalid origin');
        return;
      }

      const user = authenticateRequest(request, db, config);
      if (
        !user ||
        user.mustChangePassword ||
        (user.role !== 'admin' && user.role !== 'operator')
      ) {
        socket.close(1008, 'Unauthorized');
        return;
      }

      const sessionId = request.query?.session;
      if (!sessionId) {
        socket.close(1008, 'Missing session');
        return;
      }

      const session = store.consume(sessionId, user.id, 'term');
      if (!session) {
        socket.close(1008, 'Invalid or expired terminal session');
        return;
      }

      const cluster = resolveCluster(db, session.clusterId);
      if (!cluster) {
        socket.close(1011, 'Cluster not found');
        return;
      }

      const basePath =
        session.guestType === 'node'
          ? `/nodes/${encodeURIComponent(session.node)}`
          : `/nodes/${encodeURIComponent(session.node)}/${session.guestType}/${session.vmid}`;

      const wsUrl = `wss://${cluster.host}:${cluster.port}/api2/json${basePath}/vncwebsocket?port=${session.port}&vncticket=${encodeURIComponent(session.ticket)}`;

      let wsHeaders: Record<string, string>;
      try {
        wsHeaders = session.pveAuthCookie
          ? { Cookie: `PVEAuthCookie=${session.pveAuthCookie}` }
          : { Authorization: getClusterAuthHeader(cluster, config.secretKey, session.userRole) };
      } catch (err) {
        socket.close(1011, err instanceof Error ? err.message : 'Cluster authentication error');
        return;
      }

      const upstream = new WebSocket(wsUrl, {
        headers: wsHeaders,
        rejectUnauthorized: cluster.verify_ssl === 1,
      });

      let authenticated = false;
      let pingTimer: NodeJS.Timeout | null = null;
      const pendingMessages: string[] = [];

      const sendEncodedToUpstream = (msgStr: string) => {
        if (upstream.readyState !== WebSocket.OPEN) return;
        try {
          const parsed = JSON.parse(msgStr) as
            | { type: 'input'; data: string }
            | { type: 'resize'; cols: number; rows: number };

          if (parsed.type === 'input' && typeof parsed.data === 'string') {
            const byteLen = Buffer.byteLength(parsed.data, 'utf8');
            upstream.send(`0:${byteLen}:${parsed.data}`);
          } else if (
            parsed.type === 'resize' &&
            Number.isFinite(parsed.cols) &&
            Number.isFinite(parsed.rows)
          ) {
            upstream.send(
              `1:${Math.max(1, Math.floor(parsed.cols))}:${Math.max(1, Math.floor(parsed.rows))}:`
            );
          }
        } catch {
          const byteLen = Buffer.byteLength(msgStr, 'utf8');
          upstream.send(`0:${byteLen}:${msgStr}`);
        }
      };

      const flushPending = () => {
        for (const msg of pendingMessages) {
          sendEncodedToUpstream(msg);
        }
        pendingMessages.length = 0;
      };

      upstream.on('open', () => {
        upstream.send(`${session.user}:${session.ticket}\n`);
        pingTimer = setInterval(() => {
          if (upstream.readyState === WebSocket.OPEN) {
            upstream.send('2');
          }
        }, 25_000);
      });

      upstream.on('message', (data) => {
        const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
        if (!authenticated) {
          authenticated = true;
          flushPending();
          if (text.startsWith('OK')) {
            const remainder = text.slice(2);
            if (remainder && socket.readyState === WebSocket.OPEN) {
              socket.send(remainder);
            }
            return;
          }
        }
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(text);
        }
      });

      socket.on('message', (raw) => {
        const msgStr = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
        if (authenticated && upstream.readyState === WebSocket.OPEN) {
          sendEncodedToUpstream(msgStr);
        } else if (
          (upstream.readyState === WebSocket.CONNECTING ||
            upstream.readyState === WebSocket.OPEN) &&
          pendingMessages.length < MAX_PENDING_WS_FRAMES
        ) {
          pendingMessages.push(msgStr);
        }
      });

      const cleanup = () => {
        pendingMessages.length = 0;
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
      };

      upstream.on('close', (code, reason) => {
        cleanup();
        if (socket.readyState === WebSocket.OPEN) {
          socket.close(safeCloseCode(code), reason.toString());
        }
      });

      upstream.on('error', () => {
        cleanup();
        if (socket.readyState === WebSocket.OPEN) {
          socket.close(1011, 'Upstream terminal connection failed');
        }
      });

      const closeUpstream = () => {
        cleanup();
        if (upstream.readyState === WebSocket.OPEN) {
          upstream.close();
        } else if (upstream.readyState === WebSocket.CONNECTING) {
          upstream.terminate();
        }
      };

      socket.on('close', closeUpstream);
      socket.on('error', closeUpstream);
    }
  );
}
