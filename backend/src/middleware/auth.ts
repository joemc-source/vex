import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config.js';
import { signSessionToken, verifySessionToken } from '../db/crypto.js';
import type { SessionRow, UserRole, UserRow } from '../db/index.js';

export interface AuthUser {
  id: string;
  sid: string;
  username: string;
  displayName: string;
  email: string;
  role: UserRole;
  mustChangePassword: boolean;
  totpEnabled: boolean;
  oidcLinked: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthUser;
  }
}

export const SESSION_COOKIE_NAME = 'vex_session';
export const SESSION_IDLE_TTL_SEC = 60 * 60 * 24; // 24 hours sliding idle window
export const SESSION_MAX_TTL_SEC = 60 * 60 * 24 * 7; // 7 days hard cap
const SESSION_SLIDE_THRESHOLD_SEC = 60 * 60 * 12; // extend when < 12h remaining

export function isSecureCookieRequest(request: FastifyRequest, config: AppConfig): boolean {
  if (typeof config.cookieSecure === 'boolean') {
    return config.cookieSecure;
  }
  return request.protocol === 'https';
}

export function setSessionCookie(
  reply: FastifyReply,
  request: FastifyRequest,
  config: AppConfig,
  token: string
): void {
  reply.setCookie(SESSION_COOKIE_NAME, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureCookieRequest(request, config),
    maxAge: SESSION_MAX_TTL_SEC,
  });
}

export function clearSessionCookie(
  reply: FastifyReply,
  request: FastifyRequest,
  config: AppConfig
): void {
  reply.clearCookie(SESSION_COOKIE_NAME, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureCookieRequest(request, config),
  });
}

export function createSession(
  db: DatabaseSync,
  user: Pick<UserRow, 'id' | 'username' | 'role' | 'token_version'>,
  config: AppConfig,
  ip?: string | null
): { sid: string; token: string } {
  const sid = crypto.randomUUID();
  const nowSec = Math.floor(Date.now() / 1000);
  const expiresAt = nowSec + SESSION_IDLE_TTL_SEC;

  db.prepare(
    `INSERT INTO sessions (id, user_id, token_version, created_at, expires_at, last_seen_at, ip)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(sid, user.id, user.token_version, nowSec, expiresAt, nowSec, ip ?? null);

  const token = signSessionToken(
    { sid, sub: user.id, username: user.username, role: user.role, tv: user.token_version },
    config.secretKey,
    SESSION_MAX_TTL_SEC
  );

  return { sid, token };
}

export function revokeSession(db: DatabaseSync, sid: string): void {
  db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
}

export function revokeUserSessions(db: DatabaseSync, userId: string, exceptSid?: string): void {
  if (exceptSid) {
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(userId, exceptSid);
  } else {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }
}

export function authenticateRequest(
  request: FastifyRequest,
  db: DatabaseSync,
  config: AppConfig
): AuthUser | null {
  const token = request.cookies?.[SESSION_COOKIE_NAME];
  if (!token) return null;

  const payload = verifySessionToken(token, config.secretKey);
  if (!payload) return null;

  const session = db
    .prepare('SELECT id, user_id, token_version, created_at, expires_at, last_seen_at FROM sessions WHERE id = ?')
    .get(payload.sid) as SessionRow | undefined;

  const nowSec = Math.floor(Date.now() / 1000);
  if (!session || session.user_id !== payload.sub || session.expires_at <= nowSec) {
    return null;
  }

  const row = db
    .prepare(
      'SELECT id, username, display_name, email, role, enabled, must_change_password, token_version, totp_enabled, oidc_issuer, oidc_subject FROM users WHERE id = ?'
    )
    .get(payload.sub) as
    | Pick<
        UserRow,
        | 'id'
        | 'username'
        | 'display_name'
        | 'email'
        | 'role'
        | 'enabled'
        | 'must_change_password'
        | 'token_version'
        | 'totp_enabled'
        | 'oidc_issuer'
        | 'oidc_subject'
      >
    | undefined;

  if (!row || row.enabled !== 1) return null;
  if (row.token_version !== payload.tv || row.token_version !== session.token_version) return null;

  // Sliding window renewal (up to hard cap of created_at + SESSION_MAX_TTL_SEC)
  const hardExpiry = session.created_at + SESSION_MAX_TTL_SEC;
  if (session.expires_at - nowSec < SESSION_SLIDE_THRESHOLD_SEC && session.expires_at < hardExpiry) {
    const nextExpiry = Math.min(nowSec + SESSION_IDLE_TTL_SEC, hardExpiry);
    db.prepare('UPDATE sessions SET expires_at = ?, last_seen_at = ? WHERE id = ?').run(
      nextExpiry,
      nowSec,
      session.id
    );
  }

  return {
    id: row.id,
    sid: session.id,
    username: row.username,
    displayName: row.display_name,
    email: row.email,
    role: row.role,
    mustChangePassword: row.must_change_password === 1,
    totpEnabled: row.totp_enabled === 1,
    oidcLinked: Boolean(row.oidc_issuer && row.oidc_subject),
  };
}

export function makeRequireAuth(
  db: DatabaseSync,
  config: AppConfig,
  options: { allowMustChangePassword?: boolean } = {}
) {
  return async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
    const user = authenticateRequest(request, db, config);
    if (!user) {
      return reply.code(401).send({ error: 'Authentication required' });
    }
    if (user.mustChangePassword && !options.allowMustChangePassword) {
      return reply.code(403).send({
        error: 'Password change required before accessing this resource',
        code: 'PASSWORD_CHANGE_REQUIRED',
      });
    }
    request.authUser = user;
  };
}

export function requireRole(allowed: UserRole[]) {
  return async function checkRole(request: FastifyRequest, reply: FastifyReply) {
    if (!request.authUser) {
      return reply.code(401).send({ error: 'Authentication required' });
    }
    if (!allowed.includes(request.authUser.role)) {
      return reply.code(403).send({ error: 'Insufficient permissions' });
    }
  };
}
