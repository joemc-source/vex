import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config.js';
import { encryptSecret } from '../db/crypto.js';
import { recordAuditLog, type ClusterRow } from '../db/index.js';
import { makeRequireAuth, requireRole } from '../middleware/auth.js';
import {
  clearClusterNodeCache,
  clearPamTicketCache,
  ProxmoxApiError,
  pveGetPamTicket,
  pveRequest,
} from '../services/proxmox.js';
import {
  clearClusterSshHostKeys,
  clearTemperatureCache,
  listClusterSshHostKeys,
  testClusterSsh,
} from '../services/temperature.js';

const HOST_REGEX = /^[a-zA-Z0-9._:-]{1,253}$/;
const TOKEN_ID_REGEX = /^[^!\s@]+@[^!\s@]+![^!\s=]+$/;
const SSH_USER_REGEX = /^[a-zA-Z0-9._-]{1,64}$/;

function strField(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function rawStrField(val: unknown): string {
  return typeof val === 'string' ? val : '';
}

export function isValidClusterHost(host: string): boolean {
  if (!host || host.includes('://') || host.includes('/') || host.includes('..')) return false;
  return HOST_REGEX.test(host);
}

export function isValidTokenId(tokenId: string): boolean {
  return TOKEN_ID_REGEX.test(tokenId);
}

export function isValidSshUsername(username: string): boolean {
  return SSH_USER_REGEX.test(username);
}

function sanitizeCluster(db: DatabaseSync, row: ClusterRow, isAdmin: boolean) {
  const base = {
    id: row.id,
    name: row.name,
    hasOpToken: Boolean(row.op_token_id && row.op_token_secret_enc),
    hasRoToken: Boolean(row.ro_token_id && row.ro_token_secret_enc),
    hasPamAuth: Boolean(row.pam_username && row.pam_password_enc),
    hasSshKey: Boolean(row.ssh_private_key_enc),
    verifySsl: row.verify_ssl === 1,
    isDefault: row.is_default === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

  if (!isAdmin) {
    return base;
  }

  return {
    ...base,
    host: row.host,
    port: row.port,
    tokenId: row.token_id,
    opTokenId: row.op_token_id ?? null,
    roTokenId: row.ro_token_id ?? null,
    pamUsername: row.pam_username ?? null,
    sshUsername: row.ssh_username ?? null,
    sshPort: row.ssh_port ?? 22,
    sshHostKeys: listClusterSshHostKeys(db, row.id),
  };
}

export function resolveCluster(db: DatabaseSync, clusterId: string): ClusterRow | null {
  if (clusterId === 'default') {
    const def = db
      .prepare('SELECT * FROM clusters ORDER BY is_default DESC, created_at ASC LIMIT 1')
      .get() as ClusterRow | undefined;
    return def ?? null;
  }
  const row = db.prepare('SELECT * FROM clusters WHERE id = ?').get(clusterId) as
    | ClusterRow
    | undefined;
  return row ?? null;
}

export function registerClusterRoutes(app: FastifyInstance, db: DatabaseSync, config: AppConfig) {
  const requireAuth = makeRequireAuth(db, config);
  const adminOnly = [requireAuth, requireRole(['admin'])];

  app.get('/api/clusters', { preHandler: [requireAuth] }, async (request) => {
    const isAdmin = request.authUser!.role === 'admin';
    const rows = db
      .prepare('SELECT * FROM clusters ORDER BY is_default DESC, created_at ASC')
      .all() as unknown as ClusterRow[];
    return { clusters: rows.map((r) => sanitizeCluster(db, r, isAdmin)) };
  });

  app.post<{
    Body: {
      name?: string;
      host?: string;
      port?: number;
      tokenId?: string;
      tokenSecret?: string;
      opTokenId?: string;
      opTokenSecret?: string;
      roTokenId?: string;
      roTokenSecret?: string;
      pamUsername?: string;
      pamPassword?: string;
      sshUsername?: string;
      sshPort?: number;
      sshPrivateKey?: string;
      verifySsl?: boolean;
      isDefault?: boolean;
    };
  }>('/api/clusters', { preHandler: adminOnly }, async (request, reply) => {
    const body = request.body ?? {};
    const name = strField(body.name);
    const host = strField(body.host);
    const port = body.port !== undefined ? Number(body.port) : 8006;
    const tokenId = strField(body.tokenId);
    const tokenSecret = strField(body.tokenSecret);
    const opTokenId = strField(body.opTokenId);
    const opTokenSecret = strField(body.opTokenSecret);
    const roTokenId = strField(body.roTokenId);
    const roTokenSecret = strField(body.roTokenSecret);
    const pamPassword = rawStrField(body.pamPassword);
    const pamUsername = pamPassword ? (strField(body.pamUsername) || 'root@pam') : '';
    const sshPrivateKey = strField(body.sshPrivateKey);
    const sshUsername = strField(body.sshUsername) || (sshPrivateKey ? 'vex-sensors' : '');
    const sshPort = body.sshPort !== undefined ? Number(body.sshPort) : 22;
    const verifySsl = body.verifySsl ? 1 : 0;

    if (!name || !host || !tokenId || !tokenSecret) {
      return reply
        .code(400)
        .send({ error: 'Name, host, tokenId, and tokenSecret are required' });
    }

    if (name.length > 100) {
      return reply.code(400).send({ error: 'Cluster name must be 100 characters or fewer' });
    }

    if (!isValidClusterHost(host)) {
      return reply
        .code(400)
        .send({ error: 'Invalid host: provide a hostname or IP address without scheme or path' });
    }

    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return reply.code(400).send({ error: 'Invalid port number' });
    }

    if (!isValidTokenId(tokenId)) {
      return reply
        .code(400)
        .send({ error: 'Invalid API tokenId format (expected user@realm!tokenname)' });
    }

    if ((opTokenId && !opTokenSecret) || (!opTokenId && opTokenSecret)) {
      return reply.code(400).send({
        error: 'Both opTokenId and opTokenSecret are required when configuring an operator token',
      });
    }

    if (opTokenId && !isValidTokenId(opTokenId)) {
      return reply.code(400).send({
        error: 'Invalid operator API tokenId format (expected user@realm!tokenname)',
      });
    }

    if ((roTokenId && !roTokenSecret) || (!roTokenId && roTokenSecret)) {
      return reply.code(400).send({
        error: 'Both roTokenId and roTokenSecret are required when configuring a read-only token',
      });
    }

    if (roTokenId && !isValidTokenId(roTokenId)) {
      return reply.code(400).send({
        error: 'Invalid read-only API tokenId format (expected user@realm!tokenname)',
      });
    }

    if (sshUsername && !isValidSshUsername(sshUsername)) {
      return reply.code(400).send({ error: 'Invalid SSH username format' });
    }

    if (!Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535) {
      return reply.code(400).send({ error: 'Invalid SSH port number' });
    }

    const existingCount = (
      db.prepare('SELECT COUNT(*) AS count FROM clusters').get() as { count: number }
    ).count;
    const isDefault = body.isDefault || existingCount === 0 ? 1 : 0;

    if (isDefault === 1) {
      db.prepare('UPDATE clusters SET is_default = 0').run();
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO clusters (id, name, host, port, token_id, token_secret_enc, op_token_id, op_token_secret_enc, ro_token_id, ro_token_secret_enc, pam_username, pam_password_enc, ssh_username, ssh_port, ssh_private_key_enc, verify_ssl, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      name,
      host,
      port,
      tokenId,
      encryptSecret(tokenSecret, config.secretKey),
      opTokenId || null,
      opTokenSecret ? encryptSecret(opTokenSecret, config.secretKey) : null,
      roTokenId || null,
      roTokenSecret ? encryptSecret(roTokenSecret, config.secretKey) : null,
      pamUsername || null,
      pamPassword ? encryptSecret(pamPassword, config.secretKey) : null,
      sshUsername || null,
      sshPort,
      sshPrivateKey ? encryptSecret(sshPrivateKey, config.secretKey) : null,
      verifySsl,
      isDefault,
      now,
      now
    );

    const created = db.prepare('SELECT * FROM clusters WHERE id = ?').get(id) as unknown as ClusterRow;

    recordAuditLog(db, {
      userId: request.authUser!.id,
      username: request.authUser!.username,
      action: 'cluster.create',
      target: `cluster:${name}`,
      method: 'POST',
      status: 201,
      ip: request.ip,
    });

    return reply.code(201).send({ cluster: sanitizeCluster(db, created, true) });
  });

  app.patch<{
    Params: { id: string };
    Body: {
      name?: string;
      host?: string;
      port?: number;
      tokenId?: string;
      tokenSecret?: string;
      opTokenId?: string;
      opTokenSecret?: string;
      clearOpToken?: boolean;
      roTokenId?: string;
      roTokenSecret?: string;
      clearRoToken?: boolean;
      pamUsername?: string;
      pamPassword?: string;
      clearPamAuth?: boolean;
      sshUsername?: string;
      sshPort?: number;
      sshPrivateKey?: string;
      clearSshKey?: boolean;
      verifySsl?: boolean;
      isDefault?: boolean;
    };
  }>('/api/clusters/:id', { preHandler: adminOnly }, async (request, reply) => {
    const existing = db.prepare('SELECT * FROM clusters WHERE id = ?').get(request.params.id) as
      | ClusterRow
      | undefined;

    if (!existing) {
      return reply.code(404).send({ error: 'Cluster not found' });
    }

    const body = request.body ?? {};
    const nextName = strField(body.name) || existing.name;
    const nextHost = strField(body.host) || existing.host;
    const nextPort = body.port !== undefined ? Number(body.port) : existing.port;
    const nextTokenId = strField(body.tokenId) || existing.token_id;
    const nextVerifySsl =
      body.verifySsl !== undefined ? (body.verifySsl ? 1 : 0) : existing.verify_ssl;

    if (nextName.length > 100) {
      return reply.code(400).send({ error: 'Cluster name must be 100 characters or fewer' });
    }

    if (!isValidClusterHost(nextHost)) {
      return reply
        .code(400)
        .send({ error: 'Invalid host: provide a hostname or IP address without scheme or path' });
    }

    if (!Number.isInteger(nextPort) || nextPort < 1 || nextPort > 65535) {
      return reply.code(400).send({ error: 'Invalid port number' });
    }

    if (!isValidTokenId(nextTokenId)) {
      return reply
        .code(400)
        .send({ error: 'Invalid API tokenId format (expected user@realm!tokenname)' });
    }

    let nextSshPort: number = existing.ssh_port ?? 22;
    if (body.sshPort !== undefined) {
      const parsedSshPort = Number(body.sshPort);
      if (!Number.isInteger(parsedSshPort) || parsedSshPort < 1 || parsedSshPort > 65535) {
        return reply.code(400).send({ error: 'Invalid SSH port number' });
      }
      nextSshPort = parsedSshPort;
    }

    // Prevent SSRF / credential exfiltration when changing endpoint or downgrading TLS verification
    const endpointChanged = nextHost !== existing.host || nextPort !== existing.port;
    const tlsDowngraded = existing.verify_ssl === 1 && nextVerifySsl === 0;
    const sshEndpointChanged =
      nextHost !== existing.host || nextSshPort !== (existing.ssh_port ?? 22);

    const providedPrimarySecret = strField(body.tokenSecret);
    const providedOpSecret = strField(body.opTokenSecret);
    const providedRoSecret = strField(body.roTokenSecret);
    const providedPamPass = rawStrField(body.pamPassword);
    const providedSshKey = strField(body.sshPrivateKey);

    if (endpointChanged || tlsDowngraded) {
      if (!providedPrimarySecret) {
        return reply.code(400).send({
          error:
            'Changing cluster host/port or disabling TLS verification requires re-entering the primary API token secret',
        });
      }
      if (existing.op_token_secret_enc && !body.clearOpToken && !providedOpSecret) {
        return reply.code(400).send({
          error:
            'Re-enter the operator API token secret (or remove it) when changing cluster endpoint or TLS settings',
        });
      }
      if (existing.ro_token_secret_enc && !body.clearRoToken && !providedRoSecret) {
        return reply.code(400).send({
          error:
            'Re-enter the read-only API token secret (or remove it) when changing cluster endpoint or TLS settings',
        });
      }
      if (existing.pam_password_enc && !body.clearPamAuth && !providedPamPass) {
        return reply.code(400).send({
          error:
            'Re-enter the PAM password (or remove PAM login) when changing cluster endpoint or TLS settings',
        });
      }
    }

    if (sshEndpointChanged && existing.ssh_private_key_enc && !body.clearSshKey && !providedSshKey) {
      return reply.code(400).send({
        error:
          'Re-enter the SSH private key (or remove it) when changing cluster host or SSH port',
      });
    }

    let nextOpTokenId: string | null = existing.op_token_id;
    let nextOpTokenEnc: string | null = existing.op_token_secret_enc;

    if (body.clearOpToken) {
      nextOpTokenId = null;
      nextOpTokenEnc = null;
    } else if (body.opTokenId !== undefined || body.opTokenSecret !== undefined) {
      const providedId = strField(body.opTokenId);
      if (!providedId && !providedOpSecret && body.opTokenId === '') {
        nextOpTokenId = null;
        nextOpTokenEnc = null;
      } else {
        nextOpTokenId = providedId || existing.op_token_id;
        nextOpTokenEnc = providedOpSecret
          ? encryptSecret(providedOpSecret, config.secretKey)
          : existing.op_token_secret_enc;
        if (!nextOpTokenId || !nextOpTokenEnc) {
          return reply.code(400).send({
            error:
              'Both opTokenId and opTokenSecret are required when configuring an operator token',
          });
        }
        if (!isValidTokenId(nextOpTokenId)) {
          return reply.code(400).send({
            error: 'Invalid operator API tokenId format (expected user@realm!tokenname)',
          });
        }
      }
    }

    let nextRoTokenId: string | null = existing.ro_token_id;
    let nextRoTokenEnc: string | null = existing.ro_token_secret_enc;

    if (body.clearRoToken) {
      nextRoTokenId = null;
      nextRoTokenEnc = null;
    } else if (body.roTokenId !== undefined || body.roTokenSecret !== undefined) {
      const providedId = strField(body.roTokenId);
      if (!providedId && !providedRoSecret && body.roTokenId === '') {
        nextRoTokenId = null;
        nextRoTokenEnc = null;
      } else {
        nextRoTokenId = providedId || existing.ro_token_id;
        nextRoTokenEnc = providedRoSecret
          ? encryptSecret(providedRoSecret, config.secretKey)
          : existing.ro_token_secret_enc;
        if (!nextRoTokenId || !nextRoTokenEnc) {
          return reply.code(400).send({
            error:
              'Both roTokenId and roTokenSecret are required when configuring a read-only token',
          });
        }
        if (!isValidTokenId(nextRoTokenId)) {
          return reply.code(400).send({
            error: 'Invalid read-only API tokenId format (expected user@realm!tokenname)',
          });
        }
      }
    }

    let nextPamUsername: string | null = existing.pam_username;
    let nextPamPasswordEnc: string | null = existing.pam_password_enc;

    if (body.clearPamAuth) {
      nextPamUsername = null;
      nextPamPasswordEnc = null;
    } else if (body.pamUsername !== undefined || body.pamPassword !== undefined) {
      const providedUser = strField(body.pamUsername);
      if (providedPamPass) {
        nextPamUsername = providedUser || existing.pam_username || 'root@pam';
        nextPamPasswordEnc = encryptSecret(providedPamPass, config.secretKey);
      } else if (providedUser && existing.pam_password_enc) {
        nextPamUsername = providedUser;
      }
    }

    let nextSshUsername: string | null = existing.ssh_username;
    let nextSshPrivateKeyEnc: string | null = existing.ssh_private_key_enc;

    if (body.clearSshKey) {
      nextSshPrivateKeyEnc = null;
      if (body.sshUsername !== undefined) {
        const provided = strField(body.sshUsername);
        if (provided && !isValidSshUsername(provided)) {
          return reply.code(400).send({ error: 'Invalid SSH username format' });
        }
        nextSshUsername = provided || null;
      } else {
        nextSshUsername = null;
      }
    } else {
      if (body.sshUsername !== undefined) {
        const provided = strField(body.sshUsername);
        if (provided && !isValidSshUsername(provided)) {
          return reply.code(400).send({ error: 'Invalid SSH username format' });
        }
        nextSshUsername = provided || null;
      }
      if (body.sshPrivateKey !== undefined && providedSshKey) {
        nextSshPrivateKeyEnc = encryptSecret(providedSshKey, config.secretKey);
        if (!nextSshUsername) {
          nextSshUsername = 'vex-sensors';
        }
      }
    }

    const nextTokenEnc = providedPrimarySecret
      ? encryptSecret(providedPrimarySecret, config.secretKey)
      : existing.token_secret_enc;

    const nextIsDefault =
      body.isDefault !== undefined ? (body.isDefault ? 1 : 0) : existing.is_default;

    if (nextIsDefault === 1) {
      db.prepare('UPDATE clusters SET is_default = 0').run();
    }

    db.prepare(
      `UPDATE clusters
       SET name = ?, host = ?, port = ?, token_id = ?, token_secret_enc = ?, op_token_id = ?, op_token_secret_enc = ?, ro_token_id = ?, ro_token_secret_enc = ?, pam_username = ?, pam_password_enc = ?, ssh_username = ?, ssh_port = ?, ssh_private_key_enc = ?, verify_ssl = ?, is_default = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      nextName,
      nextHost,
      nextPort,
      nextTokenId,
      nextTokenEnc,
      nextOpTokenId,
      nextOpTokenEnc,
      nextRoTokenId,
      nextRoTokenEnc,
      nextPamUsername,
      nextPamPasswordEnc,
      nextSshUsername,
      nextSshPort,
      nextSshPrivateKeyEnc,
      nextVerifySsl,
      nextIsDefault,
      new Date().toISOString(),
      existing.id
    );

    if (sshEndpointChanged) {
      clearClusterSshHostKeys(db, existing.id);
    }
    clearPamTicketCache(existing.id);
    clearTemperatureCache(existing.id);
    clearClusterNodeCache(existing.id);

    const updated = db.prepare('SELECT * FROM clusters WHERE id = ?').get(existing.id) as unknown as ClusterRow;

    recordAuditLog(db, {
      userId: request.authUser!.id,
      username: request.authUser!.username,
      action: 'cluster.update',
      target: `cluster:${updated.name}`,
      method: 'PATCH',
      status: 200,
      ip: request.ip,
    });

    return { cluster: sanitizeCluster(db, updated, true) };
  });

  app.delete<{ Params: { id: string } }>(
    '/api/clusters/:id/ssh-host-keys',
    { preHandler: adminOnly },
    async (request, reply) => {
      const existing = db.prepare('SELECT * FROM clusters WHERE id = ?').get(request.params.id) as
        | ClusterRow
        | undefined;
      if (!existing) {
        return reply.code(404).send({ error: 'Cluster not found' });
      }
      const cleared = clearClusterSshHostKeys(db, existing.id);
      clearTemperatureCache(existing.id);

      recordAuditLog(db, {
        userId: request.authUser!.id,
        username: request.authUser!.username,
        action: 'cluster.ssh_host_keys_reset',
        target: `cluster:${existing.name}`,
        method: 'DELETE',
        status: 200,
        details: JSON.stringify({ cleared }),
        ip: request.ip,
      });

      return { ok: true, cleared };
    }
  );

  app.delete<{ Params: { id: string } }>(
    '/api/clusters/:id',
    { preHandler: adminOnly },
    async (request, reply) => {
      const existing = db.prepare('SELECT * FROM clusters WHERE id = ?').get(request.params.id) as
        | ClusterRow
        | undefined;

      if (!existing) {
        return reply.code(404).send({ error: 'Cluster not found' });
      }

      db.prepare('DELETE FROM clusters WHERE id = ?').run(existing.id);
      clearPamTicketCache(existing.id);
      clearTemperatureCache(existing.id);
      clearClusterNodeCache(existing.id);

      if (existing.is_default === 1) {
        const first = db
          .prepare('SELECT id FROM clusters ORDER BY created_at ASC LIMIT 1')
          .get() as { id: string } | undefined;
        if (first) {
          db.prepare('UPDATE clusters SET is_default = 1 WHERE id = ?').run(first.id);
        }
      }

      recordAuditLog(db, {
        userId: request.authUser!.id,
        username: request.authUser!.username,
        action: 'cluster.delete',
        target: `cluster:${existing.name}`,
        method: 'DELETE',
        status: 200,
        ip: request.ip,
      });

      return { ok: true };
    }
  );

  app.post<{ Params: { id: string } }>(
    '/api/clusters/:id/test',
    { preHandler: adminOnly },
    async (request, reply) => {
      const cluster = resolveCluster(db, request.params.id);
      if (!cluster) {
        return reply.code(404).send({ error: 'Cluster not found' });
      }

      const start = Date.now();
      try {
        const version = await pveRequest<{ version: string; release: string; repoid: string }>(
          cluster,
          config.secretKey,
          'GET',
          '/version',
          { tokenRole: 'admin' }
        );

        let opOk: boolean | undefined;
        let opError: string | undefined;
        if (cluster.op_token_id && cluster.op_token_secret_enc) {
          try {
            await pveRequest<{ version: string }>(cluster, config.secretKey, 'GET', '/version', {
              tokenRole: 'operator',
            });
            opOk = true;
          } catch (opErr) {
            opOk = false;
            opError =
              opErr instanceof ProxmoxApiError
                ? opErr.message
                : 'Operator token verification failed';
          }
        }

        let roOk: boolean | undefined;
        let roError: string | undefined;
        if (cluster.ro_token_id && cluster.ro_token_secret_enc) {
          try {
            await pveRequest<{ version: string }>(cluster, config.secretKey, 'GET', '/version', {
              tokenRole: 'viewer',
            });
            roOk = true;
          } catch (roErr) {
            roOk = false;
            roError =
              roErr instanceof ProxmoxApiError
                ? roErr.message
                : 'Read-only token verification failed';
          }
        }

        let pamOk: boolean | undefined;
        let pamError: string | undefined;
        if (cluster.pam_username && cluster.pam_password_enc) {
          try {
            await pveGetPamTicket(cluster, config.secretKey, true);
            pamOk = true;
          } catch (pamErr) {
            pamOk = false;
            pamError =
              pamErr instanceof ProxmoxApiError
                ? pamErr.message
                : 'PAM authentication verification failed';
          }
        }

        const sshTest = await testClusterSsh(db, cluster, config.secretKey);

        return {
          ok: true,
          latencyMs: Date.now() - start,
          version,
          ...(opOk !== undefined ? { opOk, opError } : {}),
          ...(roOk !== undefined ? { roOk, roError } : {}),
          ...(pamOk !== undefined ? { pamOk, pamError } : {}),
          ...(sshTest.configured
            ? {
                sshOk: sshTest.ok,
                sshMode: sshTest.mode,
                sshSensors: sshTest.sensorCount,
                sshHostKeyFingerprint: sshTest.hostKeyFingerprint,
                sshError: sshTest.error,
              }
            : {}),
        };
      } catch (err) {
        if (err instanceof ProxmoxApiError) {
          return reply.code(err.status >= 400 && err.status < 600 ? err.status : 502).send({
            ok: false,
            error: err.message,
          });
        }
        return reply.code(502).send({ ok: false, error: 'Connection test failed' });
      }
    }
  );
}
