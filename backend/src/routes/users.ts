import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config.js';
import { hashPassword } from '../db/crypto.js';
import { recordAuditLog, type UserRole, type UserRow } from '../db/index.js';
import { makeRequireAuth, requireRole, revokeUserSessions } from '../middleware/auth.js';

const VALID_ROLES: UserRole[] = ['admin', 'operator', 'viewer'];

function sanitizeUser(row: UserRow) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    email: row.email,
    role: row.role,
    enabled: row.enabled === 1,
    mustChangePassword: row.must_change_password === 1,
    totpEnabled: row.totp_enabled === 1,
    oidcLinked: Boolean(row.oidc_issuer && row.oidc_subject),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastLoginAt: row.last_login_at,
  };
}

function countActiveAdmins(db: DatabaseSync, excludeUserId?: string): number {
  const row = excludeUserId
    ? (db
        .prepare(
          "SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND enabled = 1 AND id != ?"
        )
        .get(excludeUserId) as { count: number })
    : (db
        .prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND enabled = 1")
        .get() as { count: number });
  return row.count;
}

export function registerUserRoutes(app: FastifyInstance, db: DatabaseSync, config: AppConfig) {
  const requireAuth = makeRequireAuth(db, config);
  const adminOnly = [requireAuth, requireRole(['admin'])];

  app.get('/api/users', { preHandler: adminOnly }, async () => {
    const rows = db.prepare('SELECT * FROM users ORDER BY created_at ASC').all() as unknown as UserRow[];
    return { users: rows.map(sanitizeUser) };
  });

  app.post<{
    Body: {
      username?: unknown;
      displayName?: unknown;
      email?: unknown;
      password?: unknown;
      role?: unknown;
      mustChangePassword?: unknown;
    };
  }>('/api/users', { preHandler: adminOnly }, async (request, reply) => {
    const body = request.body ?? {};
    if (body.username !== undefined && typeof body.username !== 'string') {
      return reply.code(400).send({ error: 'Username must be a string' });
    }
    if (body.displayName !== undefined && typeof body.displayName !== 'string') {
      return reply.code(400).send({ error: 'Display name must be a string' });
    }
    if (body.email !== undefined && typeof body.email !== 'string') {
      return reply.code(400).send({ error: 'Email must be a string' });
    }
    if (body.password !== undefined && typeof body.password !== 'string') {
      return reply.code(400).send({ error: 'Password must be a string' });
    }

    const username = (body.username ?? '').trim();
    const displayName = (body.displayName ?? '').trim();
    const email = (body.email ?? '').trim();
    const password = body.password ?? '';
    const role = (body.role ?? 'viewer') as UserRole;
    const mustChangePassword = body.mustChangePassword ? 1 : 0;

    if (!/^[a-zA-Z0-9._-]{2,32}$/.test(username)) {
      return reply.code(400).send({
        error: 'Username must be 2–32 characters (letters, numbers, ., _, -)',
      });
    }

    if (displayName.length > 100 || email.length > 254) {
      return reply.code(400).send({ error: 'Display name or email exceeds maximum length' });
    }

    if (password.length < 8 || password.length > 256) {
      return reply.code(400).send({ error: 'Password must be between 8 and 256 characters' });
    }

    if (!VALID_ROLES.includes(role)) {
      return reply.code(400).send({ error: 'Invalid role' });
    }

    const existing = db
      .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1')
      .get(username);
    if (existing) {
      return reply.code(409).send({ error: `Username '${username}' already exists` });
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const passwordHash = await hashPassword(password);

    db.prepare(
      `INSERT INTO users (id, username, display_name, email, password_hash, role, enabled, must_change_password, token_version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, 1, ?, ?)`
    ).run(
      id,
      username,
      displayName || username,
      email,
      passwordHash,
      role,
      mustChangePassword,
      now,
      now
    );

    const created = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow;

    recordAuditLog(db, {
      userId: request.authUser!.id,
      username: request.authUser!.username,
      action: 'user.create',
      target: `user:${username}`,
      method: 'POST',
      status: 201,
      details: JSON.stringify({ role }),
      ip: request.ip,
    });

    return reply.code(201).send({ user: sanitizeUser(created) });
  });

  app.patch<{
    Params: { id: string };
    Body: {
      displayName?: unknown;
      email?: unknown;
      role?: unknown;
      enabled?: unknown;
      password?: unknown;
      mustChangePassword?: unknown;
      resetTotp?: unknown;
      unlinkOidc?: unknown;
    };
  }>('/api/users/:id', { preHandler: adminOnly }, async (request, reply) => {
    const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(request.params.id) as
      | UserRow
      | undefined;

    if (!existing) {
      return reply.code(404).send({ error: 'User not found' });
    }

    const body = request.body ?? {};
    if (body.displayName !== undefined && typeof body.displayName !== 'string') {
      return reply.code(400).send({ error: 'Display name must be a string' });
    }
    if (body.email !== undefined && typeof body.email !== 'string') {
      return reply.code(400).send({ error: 'Email must be a string' });
    }
    if (body.password !== undefined && typeof body.password !== 'string') {
      return reply.code(400).send({ error: 'Password must be a string' });
    }

    const nextRole = (body.role ?? existing.role) as UserRole;
    const nextEnabled =
      body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled;

    if (!VALID_ROLES.includes(nextRole)) {
      return reply.code(400).send({ error: 'Invalid role' });
    }

    if (
      existing.role === 'admin' &&
      existing.enabled === 1 &&
      (nextRole !== 'admin' || nextEnabled !== 1) &&
      countActiveAdmins(db, existing.id) === 0
    ) {
      return reply
        .code(400)
        .send({ error: 'Cannot demote or disable the last active admin user' });
    }

    let nextPasswordHash = existing.password_hash;
    let passwordChanged = false;
    if (body.password !== undefined && body.password !== '') {
      if (body.password.length < 8 || body.password.length > 256) {
        return reply.code(400).send({ error: 'Password must be between 8 and 256 characters' });
      }
      nextPasswordHash = await hashPassword(body.password);
      passwordChanged = true;
    }

    const nextDisplayName =
      body.displayName !== undefined ? body.displayName.trim() : existing.display_name;
    const nextEmail = body.email !== undefined ? body.email.trim() : existing.email;

    if (nextDisplayName.length > 100 || nextEmail.length > 254) {
      return reply.code(400).send({ error: 'Display name or email exceeds maximum length' });
    }

    const nextMustChange =
      body.mustChangePassword !== undefined
        ? body.mustChangePassword
          ? 1
          : 0
        : existing.must_change_password;

    const resetTotp = body.resetTotp === true;
    const nextTotpEnabled = resetTotp ? 0 : existing.totp_enabled;
    const nextTotpSecretEnc = resetTotp ? null : existing.totp_secret_enc;
    const nextTotpRecoveryHashes = resetTotp ? null : existing.totp_recovery_hashes;
    const nextTotpLastStep = resetTotp ? null : existing.totp_last_step;

    const unlinkOidc = body.unlinkOidc === true;
    const nextOidcIssuer = unlinkOidc ? null : existing.oidc_issuer;
    const nextOidcSubject = unlinkOidc ? null : existing.oidc_subject;

    const shouldRevokeSessions =
      passwordChanged ||
      resetTotp ||
      unlinkOidc ||
      nextRole !== existing.role ||
      nextEnabled !== existing.enabled;
    const nextTokenVersion = shouldRevokeSessions
      ? existing.token_version + 1
      : existing.token_version;

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE users
       SET display_name = ?, email = ?, role = ?, enabled = ?, password_hash = ?, must_change_password = ?, totp_enabled = ?, totp_secret_enc = ?, totp_recovery_hashes = ?, totp_last_step = ?, oidc_issuer = ?, oidc_subject = ?, token_version = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      nextDisplayName,
      nextEmail,
      nextRole,
      nextEnabled,
      nextPasswordHash,
      nextMustChange,
      nextTotpEnabled,
      nextTotpSecretEnc,
      nextTotpRecoveryHashes,
      nextTotpLastStep,
      nextOidcIssuer,
      nextOidcSubject,
      nextTokenVersion,
      now,
      existing.id
    );

    if (shouldRevokeSessions) {
      revokeUserSessions(db, existing.id);
    }

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(existing.id) as unknown as UserRow;

    recordAuditLog(db, {
      userId: request.authUser!.id,
      username: request.authUser!.username,
      action: 'user.update',
      target: `user:${existing.username}`,
      method: 'PATCH',
      status: 200,
      details: JSON.stringify({
        role: nextRole,
        enabled: nextEnabled === 1,
        passwordChanged,
        resetTotp,
        unlinkOidc,
      }),
      ip: request.ip,
    });

    return { user: sanitizeUser(updated) };
  });

  app.delete<{ Params: { id: string } }>(
    '/api/users/:id',
    { preHandler: adminOnly },
    async (request, reply) => {
      const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(request.params.id) as
        | UserRow
        | undefined;

      if (!existing) {
        return reply.code(404).send({ error: 'User not found' });
      }

      if (existing.id === request.authUser!.id) {
        return reply.code(400).send({ error: 'You cannot delete your own account' });
      }

      if (
        existing.role === 'admin' &&
        existing.enabled === 1 &&
        countActiveAdmins(db, existing.id) === 0
      ) {
        return reply.code(400).send({ error: 'Cannot delete the last active admin user' });
      }

      db.prepare('DELETE FROM users WHERE id = ?').run(existing.id);

      recordAuditLog(db, {
        userId: request.authUser!.id,
        username: request.authUser!.username,
        action: 'user.delete',
        target: `user:${existing.username}`,
        method: 'DELETE',
        status: 200,
        ip: request.ip,
      });

      return { ok: true };
    }
  );
}
