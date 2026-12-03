import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config.js';
import {
  buildOtpauthUri,
  decryptSecret,
  encryptSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hashPassword,
  hashRecoveryCode,
  signTotpChallengeToken,
  verifyAndConsumeRecoveryCode,
  verifyDummyPassword,
  verifyPassword,
  verifyTotpChallengeToken,
  verifyTotpCodeStep,
} from '../db/crypto.js';
import { recordAuditLog, type UserRow } from '../db/index.js';
import {
  authenticateRequest,
  clearSessionCookie,
  createSession,
  isSecureCookieRequest,
  makeRequireAuth,
  revokeSession,
  revokeUserSessions,
  setSessionCookie,
} from '../middleware/auth.js';
import { APP_VERSION } from '../version.js';

export const TOTP_CHALLENGE_COOKIE = 'vex_totp_challenge';

interface RateLimitRecord {
  count: number;
  resetAt: number;
}

const MAX_RATE_LIMIT_ENTRIES = 10_000;
const MAX_CHALLENGE_ATTEMPTS = 5;

function strField(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function rawStrField(val: unknown): string {
  return typeof val === 'string' ? val : '';
}

export function registerAuthRoutes(app: FastifyInstance, db: DatabaseSync, config: AppConfig) {
  const requireAuth = makeRequireAuth(db, config);
  const requireAuthAllowPwChange = makeRequireAuth(db, config, { allowMustChangePassword: true });

  const ipAttempts = new Map<string, RateLimitRecord>();
  const accountAttempts = new Map<string, RateLimitRecord>();
  const challengeAttempts = new Map<string, RateLimitRecord>();
  const consumedChallenges = new Map<string, number>();

  function pruneMap(map: Map<string, RateLimitRecord>, nowMs: number) {
    if (map.size < 256) return;
    for (const [k, rec] of map.entries()) {
      if (rec.resetAt <= nowMs) map.delete(k);
    }
    if (map.size > MAX_RATE_LIMIT_ENTRIES) {
      const excess = map.size - MAX_RATE_LIMIT_ENTRIES;
      let removed = 0;
      for (const k of map.keys()) {
        map.delete(k);
        removed += 1;
        if (removed >= excess) break;
      }
    }
  }

  function pruneConsumed(nowMs: number) {
    if (consumedChallenges.size < 256) return;
    for (const [k, expMs] of consumedChallenges.entries()) {
      if (expMs <= nowMs) consumedChallenges.delete(k);
    }
  }

  function isLimited(
    map: Map<string, RateLimitRecord>,
    key: string,
    maxCount: number,
    nowMs: number
  ): boolean {
    const rec = map.get(key);
    return Boolean(rec && rec.resetAt > nowMs && rec.count >= maxCount);
  }

  function bumpLimit(
    map: Map<string, RateLimitRecord>,
    key: string,
    windowMs: number,
    nowMs: number
  ): number {
    const rec = map.get(key);
    const nextCount = rec && rec.resetAt > nowMs ? rec.count + 1 : 1;
    map.set(key, { count: nextCount, resetAt: nowMs + windowMs });
    return nextCount;
  }

  app.post<{ Body: { username?: string; password?: string } }>(
    '/api/auth/login',
    async (request, reply) => {
      const username = strField(request.body?.username);
      const password = rawStrField(request.body?.password);

      if (!username || !password) {
        return reply.code(400).send({ error: 'Username and password are required' });
      }

      const nowMs = Date.now();
      pruneMap(ipAttempts, nowMs);
      pruneMap(accountAttempts, nowMs);

      const lowerUser = username.toLowerCase();
      const ipKey = `login:${request.ip}:${lowerUser}`;
      const acctKey = `login:${lowerUser}`;

      // Stop writing audit logs once rate-limited
      if (isLimited(ipAttempts, ipKey, 10, nowMs) || isLimited(accountAttempts, acctKey, 15, nowMs)) {
        return reply
          .code(429)
          .send({ error: 'Too many failed login attempts. Please wait a few minutes.' });
      }

      const user = db
        .prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1')
        .get(username) as UserRow | undefined;

      let passwordValid = false;
      if (user && user.enabled === 1) {
        passwordValid = await verifyPassword(password, user.password_hash);
      } else {
        // Constant-time mitigation against username enumeration
        await verifyDummyPassword(password);
      }

      if (!user || user.enabled !== 1 || !passwordValid) {
        bumpLimit(ipAttempts, ipKey, 60_000, nowMs);
        bumpLimit(accountAttempts, acctKey, 5 * 60_000, nowMs);
        recordAuditLog(db, {
          userId: user?.id ?? null,
          username,
          action: 'auth.login_failed',
          target: 'vex',
          method: 'POST',
          status: 401,
          ip: request.ip,
        });
        return reply.code(401).send({ error: 'Invalid username or password' });
      }

      ipAttempts.delete(ipKey);
      accountAttempts.delete(acctKey);

      if (user.totp_enabled === 1 && user.totp_secret_enc) {
        const challengeToken = signTotpChallengeToken(
          { sub: user.id, tv: user.token_version },
          config.secretKey
        );
        return {
          requiresTotp: true,
          challengeToken,
        };
      }

      const nowIso = new Date().toISOString();
      db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowIso, user.id);

      const { token } = createSession(db, user, config, request.ip);
      setSessionCookie(reply, request, config, token);

      recordAuditLog(db, {
        userId: user.id,
        username: user.username,
        action: 'auth.login',
        target: 'vex',
        method: 'POST',
        status: 200,
        ip: request.ip,
      });

      return {
        user: {
          id: user.id,
          username: user.username,
          displayName: user.display_name,
          email: user.email,
          role: user.role,
          mustChangePassword: user.must_change_password === 1,
          totpEnabled: user.totp_enabled === 1,
          oidcLinked: Boolean(user.oidc_issuer && user.oidc_subject),
        },
      };
    }
  );

  app.post<{ Body: { challengeToken?: string; code?: string } }>(
    '/api/auth/login/totp',
    async (request, reply) => {
      const challengeToken =
        strField(request.body?.challengeToken) ||
        strField(request.cookies?.[TOTP_CHALLENGE_COOKIE]);
      const code = strField(request.body?.code);

      if (!challengeToken || !code) {
        return reply.code(400).send({ error: 'Challenge token and verification code are required' });
      }

      const payload = verifyTotpChallengeToken(challengeToken, config.secretKey);
      if (!payload) {
        reply.clearCookie(TOTP_CHALLENGE_COOKIE, {
          path: '/api/auth',
          httpOnly: true,
          sameSite: 'lax',
          secure: isSecureCookieRequest(request, config),
        });
        return reply.code(401).send({ error: '2FA challenge expired or invalid. Please sign in again.' });
      }

      const nowMs = Date.now();
      pruneMap(ipAttempts, nowMs);
      pruneMap(accountAttempts, nowMs);
      pruneMap(challengeAttempts, nowMs);
      pruneConsumed(nowMs);

      if (consumedChallenges.has(payload.jti)) {
        return reply.code(401).send({ error: '2FA challenge has already been used. Please sign in again.' });
      }

      const ipKey = `totp:${request.ip}:${payload.sub}`;
      const acctKey = `totp:${payload.sub}`;
      const jtiKey = `jti:${payload.jti}`;

      if (
        isLimited(challengeAttempts, jtiKey, MAX_CHALLENGE_ATTEMPTS, nowMs) ||
        isLimited(ipAttempts, ipKey, 10, nowMs) ||
        isLimited(accountAttempts, acctKey, 10, nowMs)
      ) {
        return reply
          .code(429)
          .send({ error: 'Too many failed 2FA attempts. Please sign in again later.' });
      }

      const user = db
        .prepare('SELECT * FROM users WHERE id = ?')
        .get(payload.sub) as UserRow | undefined;

      if (
        !user ||
        user.enabled !== 1 ||
        user.token_version !== payload.tv ||
        user.totp_enabled !== 1 ||
        !user.totp_secret_enc
      ) {
        return reply.code(401).send({ error: '2FA challenge is no longer valid' });
      }

      const secret = decryptSecret(user.totp_secret_enc, config.secretKey);
      const totpResult = verifyTotpCodeStep(secret, code, {
        lastUsedStep: user.totp_last_step,
      });
      let verified = totpResult.valid;
      let usedRecoveryCode = false;

      if (!verified && user.totp_recovery_hashes) {
        let hashes: string[] = [];
        try {
          hashes = JSON.parse(user.totp_recovery_hashes) as string[];
        } catch {
          hashes = [];
        }
        const recResult = verifyAndConsumeRecoveryCode(code, hashes, config.secretKey);
        if (recResult.matched) {
          verified = true;
          usedRecoveryCode = true;
          db.prepare('UPDATE users SET totp_recovery_hashes = ?, updated_at = ? WHERE id = ?').run(
            JSON.stringify(recResult.remainingHashes),
            new Date().toISOString(),
            user.id
          );
        }
      }

      if (!verified) {
        bumpLimit(ipAttempts, ipKey, 60_000, nowMs);
        bumpLimit(accountAttempts, acctKey, 5 * 60_000, nowMs);
        bumpLimit(challengeAttempts, jtiKey, 5 * 60_000, nowMs);
        recordAuditLog(db, {
          userId: user.id,
          username: user.username,
          action: 'auth.totp_failed',
          target: 'vex',
          method: 'POST',
          status: 401,
          ip: request.ip,
        });
        return reply.code(401).send({ error: 'Invalid verification or recovery code' });
      }

      // Single-use challenge consumption + TOTP replay step tracking
      consumedChallenges.set(payload.jti, payload.exp * 1000);
      ipAttempts.delete(ipKey);
      accountAttempts.delete(acctKey);
      challengeAttempts.delete(jtiKey);

      const nowIso = new Date().toISOString();
      if (totpResult.step !== null) {
        db.prepare('UPDATE users SET last_login_at = ?, totp_last_step = ? WHERE id = ?').run(
          nowIso,
          totpResult.step,
          user.id
        );
      } else {
        db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowIso, user.id);
      }

      reply.clearCookie(TOTP_CHALLENGE_COOKIE, {
        path: '/api/auth',
        httpOnly: true,
        sameSite: 'lax',
        secure: isSecureCookieRequest(request, config),
      });

      const { token } = createSession(db, user, config, request.ip);
      setSessionCookie(reply, request, config, token);

      recordAuditLog(db, {
        userId: user.id,
        username: user.username,
        action: usedRecoveryCode ? 'auth.login_recovery_code' : 'auth.login_totp',
        target: 'vex',
        method: 'POST',
        status: 200,
        ip: request.ip,
      });

      return {
        usedRecoveryCode,
        user: {
          id: user.id,
          username: user.username,
          displayName: user.display_name,
          email: user.email,
          role: user.role,
          mustChangePassword: user.must_change_password === 1,
          totpEnabled: true,
          oidcLinked: Boolean(user.oidc_issuer && user.oidc_subject),
        },
      };
    }
  );

  app.post('/api/auth/totp/setup', { preHandler: [requireAuth] }, async (request, reply) => {
    const authUser = request.authUser!;
    const row = db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(authUser.id) as UserRow | undefined;

    if (!row) {
      return reply.code(404).send({ error: 'User not found' });
    }
    if (row.totp_enabled === 1) {
      return reply
        .code(400)
        .send({ error: 'Two-factor authentication is already enabled. Disable it first to reconfigure.' });
    }

    const secret = generateTotpSecret();
    const enc = encryptSecret(secret, config.secretKey);
    db.prepare('UPDATE users SET totp_secret_enc = ?, updated_at = ? WHERE id = ?').run(
      enc,
      new Date().toISOString(),
      row.id
    );

    return {
      secret,
      otpauthUri: buildOtpauthUri(row.username, secret, 'Vex'),
    };
  });

  app.post<{ Body: { code?: string } }>(
    '/api/auth/totp/verify',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const code = strField(request.body?.code);
      if (!code) {
        return reply.code(400).send({ error: '6-digit verification code is required' });
      }

      const authUser = request.authUser!;
      const row = db
        .prepare('SELECT * FROM users WHERE id = ?')
        .get(authUser.id) as UserRow | undefined;

      if (!row || !row.totp_secret_enc) {
        return reply.code(400).send({ error: 'No pending 2FA setup found. Start setup first.' });
      }
      if (row.totp_enabled === 1) {
        return reply.code(400).send({ error: 'Two-factor authentication is already enabled' });
      }

      const secret = decryptSecret(row.totp_secret_enc, config.secretKey);
      const totpResult = verifyTotpCodeStep(secret, code);
      if (!totpResult.valid) {
        return reply.code(400).send({ error: 'Invalid 6-digit verification code' });
      }

      const recoveryCodes = generateRecoveryCodes(8);
      const recoveryHashes = recoveryCodes.map((c) => hashRecoveryCode(c, config.secretKey));
      const nowIso = new Date().toISOString();

      db.prepare(
        'UPDATE users SET totp_enabled = 1, totp_recovery_hashes = ?, totp_last_step = ?, updated_at = ? WHERE id = ?'
      ).run(JSON.stringify(recoveryHashes), totpResult.step, nowIso, row.id);

      recordAuditLog(db, {
        userId: row.id,
        username: row.username,
        action: 'auth.totp_enable',
        target: `user:${row.username}`,
        method: 'POST',
        status: 200,
        ip: request.ip,
      });

      return { ok: true, recoveryCodes };
    }
  );

  app.post<{ Body: { currentPassword?: string; code?: string } }>(
    '/api/auth/totp/disable',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const currentPassword = rawStrField(request.body?.currentPassword);
      const code = strField(request.body?.code);
      if (!currentPassword || !code) {
        return reply.code(400).send({
          error: 'Both current password and a valid 2FA or recovery code are required to disable 2FA',
        });
      }

      const authUser = request.authUser!;
      const row = db
        .prepare('SELECT * FROM users WHERE id = ?')
        .get(authUser.id) as UserRow | undefined;

      if (!row || !(await verifyPassword(currentPassword, row.password_hash))) {
        return reply.code(400).send({ error: 'Current password is incorrect' });
      }

      if (row.totp_enabled !== 1 || !row.totp_secret_enc) {
        return reply.code(400).send({ error: 'Two-factor authentication is not enabled' });
      }

      const secret = decryptSecret(row.totp_secret_enc, config.secretKey);
      let codeValid = verifyTotpCodeStep(secret, code, {
        lastUsedStep: row.totp_last_step,
      }).valid;

      if (!codeValid && row.totp_recovery_hashes) {
        let hashes: string[] = [];
        try {
          hashes = JSON.parse(row.totp_recovery_hashes) as string[];
        } catch {
          hashes = [];
        }
        codeValid = verifyAndConsumeRecoveryCode(code, hashes, config.secretKey).matched;
      }

      if (!codeValid) {
        return reply.code(400).send({ error: 'Invalid 2FA or recovery code' });
      }

      const nextTokenVersion = row.token_version + 1;
      const nowIso = new Date().toISOString();
      db.prepare(
        `UPDATE users
         SET totp_enabled = 0, totp_secret_enc = NULL, totp_recovery_hashes = NULL, totp_last_step = NULL, token_version = ?, updated_at = ?
         WHERE id = ?`
      ).run(nextTokenVersion, nowIso, row.id);

      revokeUserSessions(db, row.id);
      const { token } = createSession(
        db,
        { id: row.id, username: row.username, role: row.role, token_version: nextTokenVersion },
        config,
        request.ip
      );
      setSessionCookie(reply, request, config, token);

      recordAuditLog(db, {
        userId: row.id,
        username: row.username,
        action: 'auth.totp_disable',
        target: `user:${row.username}`,
        method: 'POST',
        status: 200,
        ip: request.ip,
      });

      return { ok: true };
    }
  );

  app.post('/api/auth/logout', async (request, reply) => {
    const authUser = authenticateRequest(request, db, config);
    if (authUser) {
      revokeSession(db, authUser.sid);
      recordAuditLog(db, {
        userId: authUser.id,
        username: authUser.username,
        action: 'auth.logout',
        target: 'vex',
        method: 'POST',
        status: 200,
        ip: request.ip,
      });
    }
    clearSessionCookie(reply, request, config);
    return { ok: true };
  });

  app.get('/api/auth/me', { preHandler: [requireAuthAllowPwChange] }, async (request) => {
    const { sid: _sid, ...publicUser } = request.authUser!;
    return { user: publicUser, version: APP_VERSION };
  });

  app.post<{ Body: { currentPassword?: string; newPassword?: string } }>(
    '/api/auth/change-password',
    { preHandler: [requireAuthAllowPwChange] },
    async (request, reply) => {
      const currentPassword = rawStrField(request.body?.currentPassword);
      const newPassword = rawStrField(request.body?.newPassword);

      if (!currentPassword || !newPassword) {
        return reply
          .code(400)
          .send({ error: 'Current password and new password are required' });
      }

      if (newPassword.length < 8 || newPassword.length > 256) {
        return reply
          .code(400)
          .send({ error: 'New password must be between 8 and 256 characters' });
      }

      const authUser = request.authUser!;
      const row = db
        .prepare('SELECT * FROM users WHERE id = ?')
        .get(authUser.id) as UserRow | undefined;

      if (!row || !(await verifyPassword(currentPassword, row.password_hash))) {
        return reply.code(400).send({ error: 'Current password is incorrect' });
      }

      const nextTokenVersion = row.token_version + 1;
      const nowIso = new Date().toISOString();
      const nextHash = await hashPassword(newPassword);

      db.prepare(
        'UPDATE users SET password_hash = ?, must_change_password = 0, token_version = ?, updated_at = ? WHERE id = ?'
      ).run(nextHash, nextTokenVersion, nowIso, row.id);

      revokeUserSessions(db, row.id);
      const { token } = createSession(
        db,
        { id: row.id, username: row.username, role: row.role, token_version: nextTokenVersion },
        config,
        request.ip
      );
      setSessionCookie(reply, request, config, token);

      recordAuditLog(db, {
        userId: row.id,
        username: row.username,
        action: 'auth.change_password',
        target: `user:${row.username}`,
        method: 'POST',
        status: 200,
        ip: request.ip,
      });

      return { ok: true };
    }
  );
}
