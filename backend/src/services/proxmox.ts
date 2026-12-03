import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import { URLSearchParams } from 'node:url';
import type { ClusterRow, UserRole } from '../db/index.js';
import { decryptSecret, SecretDecryptionError } from '../db/crypto.js';

export class ProxmoxApiError extends Error {
  status: number;
  details?: unknown;

  constructor(message: string, status = 502, details?: unknown) {
    super(message);
    this.name = 'ProxmoxApiError';
    this.status = status;
    this.details = details;
  }
}

export interface PamTicket {
  ticket: string;
  csrfToken: string;
}

export interface PveRequestOptions {
  query?: Record<string, unknown>;
  body?: Record<string, unknown> | Buffer;
  contentType?: string;
  timeoutMs?: number;
  useReadOnly?: boolean;
  tokenRole?: UserRole;
  pamTicket?: PamTicket;
  noAuth?: boolean;
}

export interface CanonicalPvePath {
  canonicalPath: string;
  encodedPath: string;
  segments: string[];
}

const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;

/**
 * Validates and canonicalizes a Proxmox API path segment-by-segment.
 * - Rejects control chars, backslashes, query/fragment injection, empty segments,
 *   malformed percent-encoding, double-encoding, and path traversal (`.` / `..`).
 * - Rejects encoded slashes (`%2F`) inside segments except for the Proxmox volume ID
 *   segment on `/nodes/{node}/storage/{storage}/content/{volid}`.
 * - Returns both the decoded `canonicalPath` (for RBAC matching) and canonically
 *   re-encoded `encodedPath` (for upstream forwarding to Proxmox).
 */
export function canonicalizePvePath(rawPath: string): CanonicalPvePath | null {
  if (!rawPath || CONTROL_CHAR_REGEX.test(rawPath)) return null;
  if (rawPath.includes('\\') || rawPath.includes('?') || rawPath.includes('#')) return null;

  const trimmed = rawPath.startsWith('/') ? rawPath.slice(1) : rawPath;
  if (!trimmed) return null;

  const rawSegments = trimmed.split('/');
  const decodedSegments: string[] = [];

  for (let i = 0; i < rawSegments.length; i++) {
    const seg = rawSegments[i];
    if (!seg) return null; // Reject empty segments (`//` or trailing `/`)

    let decoded: string;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return null;
    }

    // Reject double-encoding (e.g., %252e or %2565)
    try {
      if (decodeURIComponent(decoded) !== decoded) {
        return null;
      }
    } catch {
      // If a literal `%` exists that fails a second decode, reject to avoid ambiguous encoding
      return null;
    }

    if (
      !decoded ||
      CONTROL_CHAR_REGEX.test(decoded) ||
      decoded.includes('\\') ||
      decoded.includes('?') ||
      decoded.includes('#')
    ) {
      return null;
    }

    const subParts = decoded.split('/');
    for (const part of subParts) {
      if (!part || part === '.' || part === '..') return null;
    }

    decodedSegments.push(decoded);
  }

  // Only allow `/` inside a single decoded segment for Proxmox volume IDs:
  // /nodes/{node}/storage/{storage}/content/{volid}
  const isStorageVolidPath =
    decodedSegments.length === 6 &&
    decodedSegments[0] === 'nodes' &&
    decodedSegments[2] === 'storage' &&
    decodedSegments[4] === 'content';

  for (let i = 0; i < decodedSegments.length; i++) {
    if (decodedSegments[i].includes('/')) {
      if (!(isStorageVolidPath && i === 5)) {
        return null;
      }
    }
  }

  const encodedSegments = decodedSegments.map((s) => encodeURIComponent(s));

  return {
    canonicalPath: `/${decodedSegments.join('/')}`,
    encodedPath: `/${encodedSegments.join('/')}`,
    segments: decodedSegments,
  };
}

export function sanitizePvePath(rawPath: string): string | null {
  return canonicalizePvePath(rawPath)?.encodedPath ?? null;
}

export function sanitizeUploadFilename(filename: string): string {
  const base = filename
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[/\\]/g, '_')
    .replace(/["';]/g, '_')
    .trim();
  const safe = base.replace(/^\.+/, '');
  return safe.slice(0, 200) || 'upload.bin';
}

function sanitizeMimeType(mimetype?: string): string {
  if (!mimetype) return 'application/octet-stream';
  const cleaned = mimetype.replace(/[\r\n\x00-\x1f\x7f;].*$/g, '').trim();
  return /^[a-zA-Z0-9.+_-]+\/[a-zA-Z0-9.+_-]+$/.test(cleaned)
    ? cleaned
    : 'application/octet-stream';
}

function encodeFormBody(body: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(body)) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'boolean') {
      params.append(key, value ? '1' : '0');
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== null) {
          params.append(key, String(item));
        }
      }
    } else {
      params.append(key, String(value));
    }
  }
  return params.toString();
}

function safeDecryptClusterSecret(ciphertext: string, secretKey: string): string {
  try {
    return decryptSecret(ciphertext, secretKey);
  } catch (err) {
    if (err instanceof SecretDecryptionError) {
      throw new ProxmoxApiError(err.message, 500);
    }
    throw new ProxmoxApiError(
      'Stored cluster credentials could not be decrypted. Re-enter them in Settings.',
      500
    );
  }
}

export function getClusterAuthHeader(
  cluster: ClusterRow,
  secretKey: string,
  roleOrReadOnly: UserRole | boolean = 'admin'
): string {
  const role: UserRole =
    typeof roleOrReadOnly === 'boolean' ? (roleOrReadOnly ? 'viewer' : 'admin') : roleOrReadOnly;

  if (role === 'viewer') {
    if (cluster.ro_token_id && cluster.ro_token_secret_enc) {
      const roSecret = safeDecryptClusterSecret(cluster.ro_token_secret_enc, secretKey);
      return `PVEAPIToken=${cluster.ro_token_id}=${roSecret}`;
    }
    throw new ProxmoxApiError(
      'Viewer access requires a Read-Only Proxmox API token (PVEAuditor) to be configured for this cluster in Settings.',
      403
    );
  }

  if (role === 'operator' && cluster.op_token_id && cluster.op_token_secret_enc) {
    const opSecret = safeDecryptClusterSecret(cluster.op_token_secret_enc, secretKey);
    return `PVEAPIToken=${cluster.op_token_id}=${opSecret}`;
  }

  const tokenSecret = safeDecryptClusterSecret(cluster.token_secret_enc, secretKey);
  return `PVEAPIToken=${cluster.token_id}=${tokenSecret}`;
}

function parseProxmoxResponse<T>(
  rawBody: string,
  statusCode: number,
  statusMessage?: string
): { ok: true; data: T } | { ok: false; error: ProxmoxApiError } {
  let parsed: { data?: T; errors?: Record<string, string>; message?: string } | null = null;
  try {
    parsed = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    parsed = null;
  }

  if (statusCode >= 400) {
    const detailMsg = parsed?.errors
      ? Object.entries(parsed.errors)
          .map(([k, v]) => `${k}: ${v}`)
          .join('; ')
      : undefined;
    const msg =
      detailMsg || parsed?.message || statusMessage || `Proxmox API error (${statusCode})`;
    return {
      ok: false,
      error: new ProxmoxApiError(msg, statusCode, parsed?.errors ?? rawBody),
    };
  }

  if (parsed && 'data' in parsed) {
    return { ok: true, data: parsed.data as T };
  }
  return { ok: true, data: (parsed as unknown as T) ?? (null as unknown as T) };
}

export async function pveRequest<T = unknown>(
  cluster: ClusterRow,
  secretKey: string,
  method: string,
  apiPath: string,
  options: PveRequestOptions = {}
): Promise<T> {
  const canonical = canonicalizePvePath(apiPath);
  if (!canonical) {
    throw new ProxmoxApiError('Invalid Proxmox API path', 400);
  }

  const queryParams = new URLSearchParams();
  if (options.query) {
    for (const [k, v] of Object.entries(options.query)) {
      if (v !== undefined && v !== null && v !== '') {
        queryParams.append(k, String(v));
      }
    }
  }

  const queryString = queryParams.toString();
  const fullPath = `/api2/json${canonical.encodedPath}${queryString ? `?${queryString}` : ''}`;

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (options.pamTicket) {
    headers.Cookie = `PVEAuthCookie=${options.pamTicket.ticket}`;
    if (method.toUpperCase() !== 'GET') {
      headers.CSRFPreventionToken = options.pamTicket.csrfToken;
    }
  } else if (!options.noAuth) {
    const role: UserRole =
      options.tokenRole ?? (options.useReadOnly ? 'viewer' : 'admin');
    headers.Authorization = getClusterAuthHeader(cluster, secretKey, role);
  }

  let payloadBuffer: Buffer | undefined;
  if (options.body) {
    if (Buffer.isBuffer(options.body)) {
      payloadBuffer = options.body;
      if (options.contentType) {
        headers['Content-Type'] = options.contentType;
      }
    } else {
      const encoded = encodeFormBody(options.body);
      payloadBuffer = Buffer.from(encoded, 'utf8');
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }
    headers['Content-Length'] = String(payloadBuffer.length);
  }

  return new Promise<T>((resolve, reject) => {
    const req = https.request(
      {
        hostname: cluster.host,
        port: cluster.port,
        path: fullPath,
        method: method.toUpperCase(),
        headers,
        rejectUnauthorized: cluster.verify_ssl === 1,
        timeout: options.timeoutMs ?? 30_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const rawBody = Buffer.concat(chunks).toString('utf8');
          const result = parseProxmoxResponse<T>(
            rawBody,
            res.statusCode ?? 502,
            res.statusMessage
          );
          if (result.ok) {
            resolve(result.data);
          } else {
            reject(result.error);
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new ProxmoxApiError('Proxmox API request timed out', 504));
    });

    req.on('error', (err) => {
      if (err instanceof ProxmoxApiError) {
        reject(err);
      } else {
        reject(new ProxmoxApiError(`Failed to reach Proxmox host: ${err.message}`, 502));
      }
    });

    if (payloadBuffer) {
      req.write(payloadBuffer);
    }
    req.end();
  });
}

interface CachedNodeList {
  expiresAt: number;
  nodes: Set<string>;
}

const clusterNodeCache = new Map<string, CachedNodeList>();
const NODE_LIST_TTL_MS = 60_000;

export function clearClusterNodeCache(clusterId?: string): void {
  if (!clusterId) {
    clusterNodeCache.clear();
    return;
  }
  clusterNodeCache.delete(clusterId);
}

/**
 * Returns the set of valid Proxmox node names for a cluster (cached 60s).
 * Used to prevent arbitrary/fake node strings from triggering SSH/DB work.
 */
export async function getClusterNodeNames(
  cluster: ClusterRow,
  secretKey: string,
  tokenRole: UserRole = 'admin'
): Promise<Set<string>> {
  const cached = clusterNodeCache.get(cluster.id);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.nodes;
  }

  const list = await pveRequest<Array<{ node?: string }>>(
    cluster,
    secretKey,
    'GET',
    '/nodes',
    { timeoutMs: 8_000, tokenRole }
  );
  const nodes = new Set<string>();
  if (Array.isArray(list)) {
    for (const item of list) {
      if (typeof item?.node === 'string' && item.node.trim()) {
        nodes.add(item.node.trim());
      }
    }
  }
  clusterNodeCache.set(cluster.id, { expiresAt: Date.now() + NODE_LIST_TTL_MS, nodes });
  return nodes;
}

interface CachedPamTicket extends PamTicket {
  expiresAt: number;
  updatedAt: string;
}

const pamTicketCache = new Map<string, CachedPamTicket>();
const PAM_TICKET_TTL_MS = 90 * 60 * 1000; // 90 minutes (PVE tickets expire at 120 minutes)

export function clearPamTicketCache(clusterId: string): void {
  pamTicketCache.delete(clusterId);
}

/**
 * Authenticates via Proxmox VE PAM ticket (`POST /access/ticket`) so node
 * `termproxy` calls (`login` / `upgrade`) execute as `root@pam` seamlessly
 * without prompting for interactive OS login.
 */
export async function pveGetPamTicket(
  cluster: ClusterRow,
  secretKey: string,
  forceRefresh = false
): Promise<PamTicket> {
  if (!cluster.pam_username || !cluster.pam_password_enc) {
    throw new ProxmoxApiError('PAM credentials are not configured for this cluster', 400);
  }

  const cached = pamTicketCache.get(cluster.id);
  if (
    !forceRefresh &&
    cached &&
    cached.updatedAt === cluster.updated_at &&
    cached.expiresAt > Date.now()
  ) {
    return { ticket: cached.ticket, csrfToken: cached.csrfToken };
  }

  const password = safeDecryptClusterSecret(cluster.pam_password_enc, secretKey);
  const res = await pveRequest<{ ticket?: string; CSRFPreventionToken?: string }>(
    cluster,
    secretKey,
    'POST',
    '/access/ticket',
    {
      body: { username: cluster.pam_username, password },
      noAuth: true,
    }
  );

  if (!res?.ticket || !res?.CSRFPreventionToken) {
    throw new ProxmoxApiError('Proxmox PAM authentication did not return a valid ticket', 502);
  }

  const entry: CachedPamTicket = {
    ticket: res.ticket,
    csrfToken: res.CSRFPreventionToken,
    expiresAt: Date.now() + PAM_TICKET_TTL_MS,
    updatedAt: cluster.updated_at,
  };
  pamTicketCache.set(cluster.id, entry);
  return { ticket: entry.ticket, csrfToken: entry.csrfToken };
}

/**
 * Streams a spooled multipart file upload to Proxmox VE with an exact
 * Content-Length header (Proxmox pveproxy rejects chunked transfer encoding).
 */
export async function pveStreamUpload<T = unknown>(
  cluster: ClusterRow,
  secretKey: string,
  apiPath: string,
  options: {
    fields: Record<string, string>;
    fileFieldName: string;
    filename: string;
    filePath: string;
    fileSize?: number;
    fileContentType?: string;
    timeoutMs?: number;
  }
): Promise<T> {
  const canonical = canonicalizePvePath(apiPath);
  if (!canonical) {
    throw new ProxmoxApiError('Invalid Proxmox API path', 400);
  }

  const fileSize = options.fileSize ?? (await fs.promises.stat(options.filePath)).size;

  const safeFilename = sanitizeUploadFilename(options.filename);
  const safeMime = sanitizeMimeType(options.fileContentType);
  const boundary = `----VexUpload${crypto.randomBytes(12).toString('hex')}`;

  const prefixParts: string[] = [];
  for (const [key, value] of Object.entries(options.fields)) {
    const safeKey = key.replace(/[\r\n"]/g, '');
    const safeVal = value.replace(/[\r\n]/g, '');
    prefixParts.push(
      `--${boundary}\r\nContent-Disposition: form-data; name="${safeKey}"\r\n\r\n${safeVal}\r\n`
    );
  }
  const safeFileFieldName = options.fileFieldName.replace(/[\r\n"]/g, '');
  prefixParts.push(
    `--${boundary}\r\nContent-Disposition: form-data; name="${safeFileFieldName}"; filename="${safeFilename}"\r\nContent-Type: ${safeMime}\r\n\r\n`
  );

  const prefixBuf = Buffer.from(prefixParts.join(''), 'utf8');
  const suffixBuf = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  const contentLength = prefixBuf.length + fileSize + suffixBuf.length;

  const authHeader = getClusterAuthHeader(cluster, secretKey, 'admin');

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const readStream = fs.createReadStream(options.filePath);

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      readStream.destroy();
      reject(err);
    };

    const req = https.request(
      {
        hostname: cluster.host,
        port: cluster.port,
        path: `/api2/json${canonical.encodedPath}`,
        method: 'POST',
        headers: {
          Authorization: authHeader,
          Accept: 'application/json',
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': String(contentLength),
        },
        rejectUnauthorized: cluster.verify_ssl === 1,
        timeout: options.timeoutMs ?? 600_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('error', (err) => {
          fail(new ProxmoxApiError(`Upload response error: ${err.message}`, 502));
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          readStream.destroy();
          const rawBody = Buffer.concat(chunks).toString('utf8');
          const result = parseProxmoxResponse<T>(
            rawBody,
            res.statusCode ?? 502,
            res.statusMessage
          );
          if (result.ok) {
            resolve(result.data);
          } else {
            reject(result.error);
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new ProxmoxApiError('Proxmox upload timed out', 504));
    });

    req.on('error', (err) => {
      if (err instanceof ProxmoxApiError) {
        fail(err);
      } else {
        fail(new ProxmoxApiError(`Upload to Proxmox failed: ${err.message}`, 502));
      }
    });

    readStream.on('error', (err) => {
      req.destroy();
      fail(new ProxmoxApiError(`Upload file read error: ${err.message}`, 500));
    });

    readStream.on('end', () => {
      if (!req.destroyed) {
        req.end(suffixBuf);
      }
    });

    readStream.on('close', () => {
      if (!readStream.readableEnded && !settled) {
        req.destroy();
        fail(new ProxmoxApiError('Upload file stream closed unexpectedly', 500));
      }
    });

    req.write(prefixBuf);
    readStream.pipe(req, { end: false });
  });
}
