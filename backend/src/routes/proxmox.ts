import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config.js';
import { recordAuditLog, type UserRole } from '../db/index.js';
import { makeRequireAuth, requireRole } from '../middleware/auth.js';
import {
  canonicalizePvePath,
  getClusterNodeNames,
  ProxmoxApiError,
  pveGetPamTicket,
  pveRequest,
  pveStreamUpload,
  sanitizeUploadFilename,
} from '../services/proxmox.js';
import { resolveCluster } from './clusters.js';
import type { ConsoleSessionStore } from './console.js';
import {
  collectNodeTemperatures,
  getTemperatureHistory,
  isValidTemperatureTimeframe,
  type TemperatureTimeframe,
} from '../services/temperature.js';

const ALLOWED_UPLOAD_CONTENT_TYPES = new Set(['iso', 'vztmpl', 'snippets', 'import']);

// Explicit GET allow-lists matched against canonical decoded Proxmox API paths
const VIEWER_GET_PATTERNS: RegExp[] = [
  /^\/version$/,
  /^\/nodes$/,
  /^\/cluster\/(resources|status|tasks|options)$/,
  /^\/cluster\/ha\/resources$/,
  /^\/cluster\/firewall\/(options|rules(\/\d+)?)$/,
  /^\/nodes\/[^/]+\/(status|rrddata|network|services|dns|aplinfo)$/,
  /^\/nodes\/[^/]+\/disks\/(list|smart|lvm|lvmthin|zfs|directory)$/,
  /^\/nodes\/[^/]+\/apt\/(update|changelog)$/,
  /^\/nodes\/[^/]+\/tasks(\/[^/]+\/status)?$/,
  /^\/nodes\/[^/]+\/firewall\/(options|rules(\/\d+)?)$/,
  /^\/nodes\/[^/]+\/storage\/[^/]+\/content$/,
  /^\/nodes\/[^/]+\/(qemu|lxc)\/\d+\/(status\/current|config|rrddata|snapshot)$/,
  /^\/nodes\/[^/]+\/(qemu|lxc)\/\d+\/firewall\/(options|rules(\/\d+)?)$/,
  /^\/nodes\/[^/]+\/qemu\/\d+\/agent\/(network-get-interfaces|get-osinfo)$/,
  /^\/nodes\/[^/]+\/lxc\/\d+\/interfaces$/,
];

const OPERATOR_EXTRA_GET_PATTERNS: RegExp[] = [
  /^\/cluster\/nextid$/,
  /^\/cluster\/backup$/,
  /^\/storage$/,
  /^\/nodes\/[^/]+\/tasks\/[^/]+\/log$/,
  /^\/nodes\/[^/]+\/syslog$/,
];

const ADMIN_EXTRA_GET_PATTERNS: RegExp[] = [
  /^\/access(\/.*)?$/,
  /^\/cluster\/config(\/.*)?$/,
  /^\/cluster\/backup\/[^/]+$/,
  /^\/storage\/[^/]+$/,
  /^\/nodes\/[^/]+\/(journal|config|hosts)$/,
  /^\/nodes\/[^/]+\/storage\/[^/]+\/content\/.+$/,
];

const OPERATOR_POST_PATTERNS: RegExp[] = [
  /^\/nodes\/[^/]+\/(qemu|lxc)\/\d+\/status\/(start|stop|shutdown|reboot|suspend|resume|reset)$/,
  /^\/nodes\/[^/]+\/(qemu|lxc)\/\d+\/(vncproxy|termproxy)$/,
  /^\/nodes\/[^/]+\/(qemu|lxc)\/\d+\/snapshot(\/[^/]+\/rollback)?$/,
  /^\/nodes\/[^/]+\/vzdump$/,
];

const OPERATOR_DELETE_PATTERNS: RegExp[] = [
  /^\/nodes\/[^/]+\/(qemu|lxc)\/\d+\/snapshot\/[^/]+$/,
];

const ADMIN_POST_PATTERNS: RegExp[] = [
  ...OPERATOR_POST_PATTERNS,
  /^\/storage$/,
  /^\/access\/users$/,
  /^\/access\/users\/[^/]+\/token\/[^/]+$/,
  /^\/cluster\/backup$/,
  /^\/cluster\/firewall\/rules$/,
  /^\/nodes\/[^/]+\/status$/,
  /^\/nodes\/[^/]+\/termproxy$/,
  /^\/nodes\/[^/]+\/network$/,
  /^\/nodes\/[^/]+\/services\/[^/]+\/(start|stop|restart|reload)$/,
  /^\/nodes\/[^/]+\/apt\/update$/,
  /^\/nodes\/[^/]+\/aplinfo$/,
  /^\/nodes\/[^/]+\/firewall\/rules$/,
  /^\/nodes\/[^/]+\/storage\/[^/]+\/download-url$/,
  /^\/nodes\/[^/]+\/(qemu|lxc)$/,
  /^\/nodes\/[^/]+\/(qemu|lxc)\/\d+\/(clone|migrate|template|move_disk|move_volume)$/,
  /^\/nodes\/[^/]+\/(qemu|lxc)\/\d+\/firewall\/rules$/,
];

const ADMIN_PUT_PATTERNS: RegExp[] = [
  /^\/access\/acl$/,
  /^\/storage\/[^/]+$/,
  /^\/cluster\/options$/,
  /^\/cluster\/backup\/[^/]+$/,
  /^\/cluster\/firewall\/(options|rules\/\d+)$/,
  /^\/nodes\/[^/]+\/network(\/[^/]+)?$/,
  /^\/nodes\/[^/]+\/dns$/,
  /^\/nodes\/[^/]+\/firewall\/(options|rules\/\d+)$/,
  /^\/nodes\/[^/]+\/storage\/[^/]+\/content\/.+$/,
  /^\/nodes\/[^/]+\/(qemu|lxc)\/\d+\/(config|resize|cloudinit)$/,
  /^\/nodes\/[^/]+\/(qemu|lxc)\/\d+\/firewall\/(options|rules\/\d+)$/,
];

const ADMIN_DELETE_PATTERNS: RegExp[] = [
  ...OPERATOR_DELETE_PATTERNS,
  /^\/storage\/[^/]+$/,
  /^\/access\/users\/[^/]+$/,
  /^\/access\/users\/[^/]+\/token\/[^/]+$/,
  /^\/cluster\/backup\/[^/]+$/,
  /^\/cluster\/firewall\/rules\/\d+$/,
  /^\/nodes\/[^/]+\/network(\/[^/]+)?$/,
  /^\/nodes\/[^/]+\/tasks\/[^/]+$/,
  /^\/nodes\/[^/]+\/firewall\/rules\/\d+$/,
  /^\/nodes\/[^/]+\/storage\/[^/]+\/content\/.+$/,
  /^\/nodes\/[^/]+\/(qemu|lxc)\/\d+$/,
  /^\/nodes\/[^/]+\/(qemu|lxc)\/\d+\/firewall\/rules\/\d+$/,
];

const ALLOWED_VZDUMP_MODES = new Set(['snapshot', 'suspend', 'stop']);
const ALLOWED_VZDUMP_COMPRESS = new Set(['0', '1', 'gzip', 'lzo', 'zstd']);
const ALLOWED_OPERATOR_VZDUMP_KEYS = new Set([
  'vmid',
  'storage',
  'mode',
  'compress',
  'notes-template',
]);
const ALLOWED_OPERATOR_SNAPSHOT_KEYS = new Set(['snapname', 'description', 'vmstate']);

export function isSensitiveReadPath(pvePath: string, role: UserRole): boolean {
  const canonical = canonicalizePvePath(pvePath);
  if (!canonical) return true;
  return !canAccessPveRoute(role, 'GET', canonical.encodedPath);
}

export function isOperatorAllowedMutation(method: string, pvePath: string): boolean {
  const canonical = canonicalizePvePath(pvePath);
  if (!canonical) return false;
  const upperMethod = method.toUpperCase();
  if (upperMethod === 'GET') {
    return (
      VIEWER_GET_PATTERNS.some((re) => re.test(canonical.canonicalPath)) ||
      OPERATOR_EXTRA_GET_PATTERNS.some((re) => re.test(canonical.canonicalPath))
    );
  }
  if (upperMethod === 'POST') {
    return OPERATOR_POST_PATTERNS.some((re) => re.test(canonical.canonicalPath));
  }
  if (upperMethod === 'DELETE') {
    return OPERATOR_DELETE_PATTERNS.some((re) => re.test(canonical.canonicalPath));
  }
  return false;
}

export function canAccessPveRoute(role: UserRole, method: string, pvePath: string): boolean {
  const canonical = canonicalizePvePath(pvePath);
  if (!canonical) return false;

  const upperMethod = method.toUpperCase();
  const pathStr = canonical.canonicalPath;

  if (upperMethod === 'GET') {
    if (VIEWER_GET_PATTERNS.some((re) => re.test(pathStr))) return true;
    if (role === 'viewer') return false;
    if (OPERATOR_EXTRA_GET_PATTERNS.some((re) => re.test(pathStr))) return true;
    if (role === 'operator') return false;
    return ADMIN_EXTRA_GET_PATTERNS.some((re) => re.test(pathStr));
  }

  if (role === 'viewer') return false;
  if (role === 'operator') return isOperatorAllowedMutation(upperMethod, pvePath);

  if (upperMethod === 'POST') return ADMIN_POST_PATTERNS.some((re) => re.test(pathStr));
  if (upperMethod === 'PUT') return ADMIN_PUT_PATTERNS.some((re) => re.test(pathStr));
  if (upperMethod === 'DELETE') return ADMIN_DELETE_PATTERNS.some((re) => re.test(pathStr));
  return false;
}

export function sanitizeOperatorMutationBody(
  method: string,
  canonicalPath: string,
  rawBody: unknown
): { ok: true; body: Record<string, unknown> } | { ok: false; error: string } {
  const bodyObj =
    rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
      ? (rawBody as Record<string, unknown>)
      : {};

  if (method.toUpperCase() === 'POST' && /^\/nodes\/[^/]+\/vzdump$/.test(canonicalPath)) {
    for (const key of Object.keys(bodyObj)) {
      if (!ALLOWED_OPERATOR_VZDUMP_KEYS.has(key)) {
        return {
          ok: false,
          error: `Operator backup requests may not specify parameter '${key}'`,
        };
      }
    }

    const rawVmid = bodyObj.vmid;
    const vmid = typeof rawVmid === 'boolean' ? NaN : Number(rawVmid);
    if (!Number.isInteger(vmid) || vmid < 1) {
      return { ok: false, error: 'Operator backups require a single valid numeric vmid' };
    }

    const sanitized: Record<string, unknown> = { vmid };
    if (bodyObj.storage !== undefined) {
      if (typeof bodyObj.storage !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(bodyObj.storage)) {
        return { ok: false, error: 'Invalid storage identifier' };
      }
      sanitized.storage = bodyObj.storage;
    }
    if (bodyObj.mode !== undefined) {
      const mode = String(bodyObj.mode);
      if (!ALLOWED_VZDUMP_MODES.has(mode)) {
        return { ok: false, error: 'Invalid backup mode (allowed: snapshot, suspend, stop)' };
      }
      sanitized.mode = mode;
    }
    if (bodyObj.compress !== undefined) {
      const compress = String(bodyObj.compress);
      if (!ALLOWED_VZDUMP_COMPRESS.has(compress)) {
        return { ok: false, error: 'Invalid compress option (allowed: 0, 1, gzip, lzo, zstd)' };
      }
      sanitized.compress = compress;
    }
    if (bodyObj['notes-template'] !== undefined) {
      if (
        typeof bodyObj['notes-template'] !== 'string' ||
        bodyObj['notes-template'].length > 200
      ) {
        return { ok: false, error: 'Invalid notes-template' };
      }
      sanitized['notes-template'] = bodyObj['notes-template'];
    }
    return { ok: true, body: sanitized };
  }

  if (
    method.toUpperCase() === 'POST' &&
    /^\/nodes\/[^/]+\/(qemu|lxc)\/\d+\/snapshot$/.test(canonicalPath)
  ) {
    for (const key of Object.keys(bodyObj)) {
      if (!ALLOWED_OPERATOR_SNAPSHOT_KEYS.has(key)) {
        return {
          ok: false,
          error: `Operator snapshot requests may not specify parameter '${key}'`,
        };
      }
    }
    const sanitized: Record<string, unknown> = {};
    if (typeof bodyObj.snapname === 'string' && bodyObj.snapname.trim()) {
      sanitized.snapname = bodyObj.snapname.trim();
    } else {
      return { ok: false, error: 'snapname is required' };
    }
    if (bodyObj.description !== undefined) {
      if (typeof bodyObj.description !== 'string' || bodyObj.description.length > 512) {
        return { ok: false, error: 'Invalid snapshot description' };
      }
      sanitized.description = bodyObj.description;
    }
    if (bodyObj.vmstate !== undefined) {
      sanitized.vmstate = bodyObj.vmstate === 1 || bodyObj.vmstate === true || bodyObj.vmstate === '1' ? 1 : 0;
    }
    return { ok: true, body: sanitized };
  }

  return { ok: true, body: bodyObj };
}

export function registerProxmoxRoutes(
  app: FastifyInstance,
  db: DatabaseSync,
  config: AppConfig,
  consoleStore: ConsoleSessionStore
) {
  const requireAuth = makeRequireAuth(db, config);

  app.post<{
    Params: { clusterId: string };
    Body: { node?: string; type?: 'qemu' | 'lxc'; vmid?: number };
  }>(
    '/api/pve/:clusterId/console/vnc',
    { preHandler: [requireAuth, requireRole(['admin', 'operator'])] },
    async (request, reply) => {
      const cluster = resolveCluster(db, request.params.clusterId);
      if (!cluster) {
        return reply.code(404).send({ error: 'Cluster not found' });
      }

      const node = typeof request.body?.node === 'string' ? request.body.node.trim() : '';
      const guestType = request.body?.type;
      const rawVmid = request.body?.vmid;
      const vmid = typeof rawVmid === 'boolean' ? NaN : Number(rawVmid);

      if (
        !node ||
        (guestType !== 'qemu' && guestType !== 'lxc') ||
        !Number.isInteger(vmid) ||
        vmid < 1
      ) {
        return reply.code(400).send({ error: 'node, type (qemu|lxc), and vmid are required' });
      }

      const userRole = request.authUser!.role;
      try {
        const res = await pveRequest<{
          port: number | string;
          ticket: string;
          upid?: string;
          user?: string;
        }>(
          cluster,
          config.secretKey,
          'POST',
          `/nodes/${encodeURIComponent(node)}/${guestType}/${vmid}/vncproxy`,
          { body: { websocket: 1 }, tokenRole: userRole }
        );

        const session = consoleStore.create({
          userId: request.authUser!.id,
          userRole,
          clusterId: cluster.id,
          kind: 'vnc',
          node,
          guestType,
          vmid,
          port: Number(res.port),
          ticket: res.ticket,
          user: res.user ?? 'root@pam',
        });

        recordAuditLog(db, {
          userId: request.authUser!.id,
          username: request.authUser!.username,
          action: 'console.vnc',
          target: `${node}/${guestType}/${vmid}`,
          method: 'POST',
          status: 200,
          ip: request.ip,
        });

        return {
          sessionId: session.id,
          ticket: res.ticket,
          upid: res.upid ?? null,
        };
      } catch (err) {
        if (err instanceof ProxmoxApiError) {
          return reply.code(err.status).send({ error: err.message, details: err.details });
        }
        return reply.code(502).send({ error: 'Failed to open VNC console' });
      }
    }
  );

  app.post<{
    Params: { clusterId: string };
    Body: { node?: string; type?: 'node' | 'qemu' | 'lxc'; vmid?: number; cmd?: string };
  }>(
    '/api/pve/:clusterId/console/term',
    { preHandler: [requireAuth, requireRole(['admin', 'operator'])] },
    async (request, reply) => {
      const cluster = resolveCluster(db, request.params.clusterId);
      if (!cluster) {
        return reply.code(404).send({ error: 'Cluster not found' });
      }

      const node = typeof request.body?.node === 'string' ? request.body.node.trim() : '';
      const guestType = request.body?.type ?? 'node';
      const rawCmd = typeof request.body?.cmd === 'string' ? request.body.cmd.trim() : '';
      const rawVmid = request.body?.vmid;
      const vmid =
        rawVmid !== undefined ? (typeof rawVmid === 'boolean' ? NaN : Number(rawVmid)) : undefined;

      if (!node || !['node', 'qemu', 'lxc'].includes(guestType)) {
        return reply.code(400).send({ error: 'Valid node and type are required' });
      }

      if (guestType !== 'node' && (vmid === undefined || !Number.isInteger(vmid) || vmid < 1)) {
        return reply.code(400).send({ error: 'vmid is required for qemu/lxc terminal' });
      }

      let cmd: 'login' | 'upgrade' | undefined;
      if (rawCmd) {
        if (rawCmd !== 'login' && rawCmd !== 'upgrade') {
          return reply.code(400).send({ error: "Unsupported terminal command (allowed: 'login', 'upgrade')" });
        }
        cmd = rawCmd;
      }

      const userRole = request.authUser!.role;
      if (guestType === 'node' && userRole !== 'admin') {
        return reply
          .code(403)
          .send({ error: 'Admin privileges are required to open a Proxmox host shell or upgrade terminal' });
      }

      if (cmd === 'upgrade' && guestType !== 'node') {
        return reply.code(400).send({ error: "Command 'upgrade' is only supported for node terminals" });
      }

      const apiPath =
        guestType === 'node'
          ? `/nodes/${encodeURIComponent(node)}/termproxy`
          : `/nodes/${encodeURIComponent(node)}/${guestType}/${vmid}/termproxy`;

      try {
        const usePamTicket =
          guestType === 'node' &&
          userRole === 'admin' &&
          Boolean(cluster.pam_username && cluster.pam_password_enc);

        let pveAuthCookie: string | undefined;
        let res: {
          port: number | string;
          ticket: string;
          upid?: string;
          user: string;
        };

        if (usePamTicket) {
          let pamTicket = await pveGetPamTicket(cluster, config.secretKey);
          try {
            res = await pveRequest(cluster, config.secretKey, 'POST', apiPath, {
              body: cmd ? { cmd } : {},
              pamTicket,
            });
          } catch (firstErr) {
            if (firstErr instanceof ProxmoxApiError && firstErr.status === 401) {
              pamTicket = await pveGetPamTicket(cluster, config.secretKey, true);
              res = await pveRequest(cluster, config.secretKey, 'POST', apiPath, {
                body: cmd ? { cmd } : {},
                pamTicket,
              });
            } else {
              throw firstErr;
            }
          }
          pveAuthCookie = pamTicket.ticket;
        } else {
          res = await pveRequest(cluster, config.secretKey, 'POST', apiPath, {
            body: cmd && guestType === 'node' ? { cmd } : {},
            tokenRole: userRole,
          });
        }

        const session = consoleStore.create({
          userId: request.authUser!.id,
          userRole,
          clusterId: cluster.id,
          kind: 'term',
          node,
          guestType,
          vmid,
          port: Number(res.port),
          ticket: res.ticket,
          user: res.user,
          pveAuthCookie,
        });

        recordAuditLog(db, {
          userId: request.authUser!.id,
          username: request.authUser!.username,
          action: cmd === 'upgrade' ? 'node.apt_upgrade' : 'console.term',
          target: guestType === 'node' ? node : `${node}/${guestType}/${vmid}`,
          method: 'POST',
          status: 200,
          ip: request.ip,
        });

        return {
          sessionId: session.id,
          upid: res.upid ?? null,
        };
      } catch (err) {
        if (err instanceof ProxmoxApiError) {
          return reply.code(err.status).send({ error: err.message, details: err.details });
        }
        return reply.code(502).send({ error: 'Failed to open terminal proxy' });
      }
    }
  );

  app.post<{ Params: { clusterId: string; node: string; storage: string } }>(
    '/api/pve/:clusterId/upload/:node/:storage',
    { preHandler: [requireAuth, requireRole(['admin'])] },
    async (request, reply) => {
      const cluster = resolveCluster(db, request.params.clusterId);
      if (!cluster) {
        return reply.code(404).send({ error: 'Cluster not found' });
      }

      const file = await request.file();
      if (!file) {
        return reply.code(400).send({ error: 'No file uploaded' });
      }

      const contentField = file.fields.content;
      const contentType =
        contentField && 'value' in contentField ? String(contentField.value).trim() : 'iso';
      if (!ALLOWED_UPLOAD_CONTENT_TYPES.has(contentType)) {
        file.file.resume();
        return reply.code(400).send({ error: `Unsupported upload content type '${contentType}'` });
      }

      const safeFilename = sanitizeUploadFilename(file.filename);
      const uploadCanonical = canonicalizePvePath(
        `/nodes/${encodeURIComponent(request.params.node)}/storage/${encodeURIComponent(
          request.params.storage
        )}/upload`
      );
      if (!uploadCanonical) {
        file.file.resume();
        return reply.code(400).send({ error: 'Invalid Proxmox API path' });
      }

      const tmpPath = path.join(os.tmpdir(), `vex-upload-${crypto.randomUUID()}`);

      try {
        try {
          await pipeline(file.file, fs.createWriteStream(tmpPath, { flags: 'wx', mode: 0o600 }));
        } catch (spoolErr) {
          const errObj = spoolErr as { code?: string; statusCode?: number; message?: string };
          if (
            file.file.truncated ||
            errObj?.code === 'FST_REQ_FILE_TOO_LARGE' ||
            errObj?.statusCode === 413
          ) {
            return reply.code(413).send({ error: 'Uploaded file exceeds the maximum allowed size' });
          }
          return reply.code(400).send({
            error: `Failed to read uploaded file: ${errObj?.message ?? 'stream error'}`,
          });
        }

        if (file.file.truncated) {
          return reply.code(413).send({ error: 'Uploaded file exceeds the maximum allowed size' });
        }

        const { size: fileSize } = await fs.promises.stat(tmpPath);

        const data = await pveStreamUpload(cluster, config.secretKey, uploadCanonical.encodedPath, {
          fields: { content: contentType },
          fileFieldName: 'filename',
          filename: safeFilename,
          filePath: tmpPath,
          fileSize,
          fileContentType: file.mimetype,
          timeoutMs: 600_000,
        });

        recordAuditLog(db, {
          userId: request.authUser!.id,
          username: request.authUser!.username,
          action: 'storage.upload',
          target: `${request.params.node}/${request.params.storage}/${safeFilename}`,
          method: 'POST',
          status: 200,
          ip: request.ip,
        });

        return { data };
      } catch (err) {
        if (err instanceof ProxmoxApiError) {
          return reply.code(err.status).send({ error: err.message, details: err.details });
        }
        return reply.code(502).send({ error: 'Upload to Proxmox failed' });
      } finally {
        await fs.promises.unlink(tmpPath).catch(() => {});
      }
    }
  );

  app.get<{
    Params: { clusterId: string; node: string };
    Querystring: { timeframe?: string };
  }>(
    '/api/pve/:clusterId/nodes/:node/temperatures',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const cluster = resolveCluster(db, request.params.clusterId);
      if (!cluster) {
        return reply.code(404).send({ error: 'Cluster not found' });
      }

      const node = typeof request.params.node === 'string' ? request.params.node.trim() : '';
      if (!node || !canonicalizePvePath(`/nodes/${encodeURIComponent(node)}`)) {
        return reply.code(400).send({ error: 'Invalid node name' });
      }

      const userRole = request.authUser!.role;
      const rawTf = request.query?.timeframe;
      const timeframe: TemperatureTimeframe = isValidTemperatureTimeframe(rawTf) ? rawTf : 'hour';

      try {
        // Validate that the requested node actually belongs to this Proxmox cluster
        const validNodes = await getClusterNodeNames(cluster, config.secretKey, userRole);
        if (!validNodes.has(node)) {
          return reply.code(404).send({ error: `Node '${node}' not found in cluster` });
        }

        const current = await collectNodeTemperatures(db, cluster, config.secretKey, node, {
          tokenRole: userRole,
        });
        const history = getTemperatureHistory(db, cluster.id, node, timeframe);
        return { current, history };
      } catch (err) {
        if (err instanceof ProxmoxApiError) {
          return reply
            .code(err.status >= 400 && err.status < 600 ? err.status : 502)
            .send({ error: err.message });
        }
        return reply.code(502).send({ error: 'Failed to read node temperatures' });
      }
    }
  );

  app.route<{
    Params: { clusterId: string; '*': string };
    Querystring: Record<string, unknown>;
    Body: Record<string, unknown>;
  }>({
    method: ['GET', 'POST', 'PUT', 'DELETE'],
    url: '/api/pve/:clusterId/*',
    preHandler: [requireAuth],
    handler: async (request, reply) => {
      const cluster = resolveCluster(db, request.params.clusterId);
      if (!cluster) {
        return reply.code(404).send({ error: 'Cluster not found' });
      }

      const rawUrlPath = (request.raw.url ?? '').split('?')[0];
      const rawMatch = /^\/api\/pve\/[^/]+(\/.*)$/.exec(rawUrlPath);
      const rawSubPath = rawMatch ? rawMatch[1] : '';
      const paramSubPath = `/${request.params['*'] ?? ''}`;

      const canonical = canonicalizePvePath(rawSubPath);
      const paramCanonical = canonicalizePvePath(paramSubPath);
      if (!canonical || !paramCanonical || canonical.canonicalPath !== paramCanonical.canonicalPath) {
        return reply.code(400).send({ error: 'Invalid Proxmox API path' });
      }

      const method = request.method.toUpperCase();
      const user = request.authUser!;

      if (!canAccessPveRoute(user.role, method, canonical.encodedPath)) {
        return reply.code(403).send({
          error: `Role '${user.role}' is not permitted to perform ${method} on ${canonical.canonicalPath}`,
        });
      }

      let forwardBody: Record<string, unknown> | undefined =
        method === 'GET' ? undefined : (request.body ?? {});

      if (user.role === 'operator' && method !== 'GET') {
        const bodyCheck = sanitizeOperatorMutationBody(method, canonical.canonicalPath, forwardBody);
        if (!bodyCheck.ok) {
          return reply.code(403).send({ error: bodyCheck.error });
        }
        forwardBody = bodyCheck.body;
      }

      try {
        const data = await pveRequest(cluster, config.secretKey, method, canonical.encodedPath, {
          query: request.query,
          body: forwardBody,
          tokenRole: user.role,
        });

        if (method !== 'GET') {
          recordAuditLog(db, {
            userId: user.id,
            username: user.username,
            action: `pve.${method.toLowerCase()}`,
            target: canonical.canonicalPath,
            method,
            status: 200,
            ip: request.ip,
          });
        }

        return { data };
      } catch (err) {
        if (err instanceof ProxmoxApiError) {
          if (method !== 'GET') {
            recordAuditLog(db, {
              userId: user.id,
              username: user.username,
              action: `pve.${method.toLowerCase()}`,
              target: canonical.canonicalPath,
              method,
              status: err.status,
              details: err.message,
              ip: request.ip,
            });
          }
          return reply
            .code(err.status >= 400 && err.status < 600 ? err.status : 502)
            .send({ error: err.message, details: err.details });
        }
        return reply.code(502).send({ error: 'Proxmox request failed' });
      }
    },
  });
}
