import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config.js';
import {
  decryptSecret,
  encryptSecret,
  generatePkcePair,
  hashPassword,
  signOidcStateToken,
  signTotpChallengeToken,
  verifyOidcStateToken,
} from '../db/crypto.js';
import { recordAuditLog, type AppSettingRow, type UserRole, type UserRow } from '../db/index.js';
import {
  authenticateRequest,
  createSession,
  isSecureCookieRequest,
  makeRequireAuth,
  requireRole,
  revokeUserSessions,
  setSessionCookie,
} from '../middleware/auth.js';
import { TOTP_CHALLENGE_COOKIE } from './auth.js';

const OIDC_SETTINGS_KEY = 'oidc';
const OIDC_STATE_COOKIE = 'vex_oidc_state';
const VALID_ROLES: UserRole[] = ['admin', 'operator', 'viewer'];

export interface StoredOidcConfig {
  enabled: boolean;
  providerName: string;
  issuerUrl: string;
  clientId: string;
  clientSecretEnc: string | null;
  redirectUri: string;
  scopes: string;
  autoProvision: boolean;
  defaultRole: UserRole;
  adminGroup: string;
  groupsClaim: string;
}

const DEFAULT_OIDC_CONFIG: StoredOidcConfig = {
  enabled: false,
  providerName: 'Single Sign-On',
  issuerUrl: '',
  clientId: '',
  clientSecretEnc: null,
  redirectUri: '',
  scopes: 'openid profile email',
  autoProvision: false,
  defaultRole: 'viewer',
  adminGroup: '',
  groupsClaim: 'groups',
};

function strField(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

export function isValidOidcUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:') return true;
    if (
      u.protocol === 'http:' &&
      (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function loadOidcConfig(db: DatabaseSync): StoredOidcConfig {
  const row = db
    .prepare('SELECT key, value, updated_at FROM app_settings WHERE key = ?')
    .get(OIDC_SETTINGS_KEY) as AppSettingRow | undefined;

  if (!row) return { ...DEFAULT_OIDC_CONFIG };
  try {
    const parsed = JSON.parse(row.value) as Partial<StoredOidcConfig>;
    return {
      ...DEFAULT_OIDC_CONFIG,
      ...parsed,
      defaultRole: VALID_ROLES.includes(parsed.defaultRole as UserRole)
        ? (parsed.defaultRole as UserRole)
        : 'viewer',
    };
  } catch {
    return { ...DEFAULT_OIDC_CONFIG };
  }
}

function sanitizeOidcConfig(cfg: StoredOidcConfig) {
  return {
    enabled: cfg.enabled,
    providerName: cfg.providerName,
    issuerUrl: cfg.issuerUrl,
    clientId: cfg.clientId,
    hasClientSecret: Boolean(cfg.clientSecretEnc),
    redirectUri: cfg.redirectUri,
    scopes: cfg.scopes,
    autoProvision: cfg.autoProvision,
    defaultRole: cfg.defaultRole,
    adminGroup: cfg.adminGroup,
    groupsClaim: cfg.groupsClaim,
  };
}

function resolveCallbackUri(request: FastifyRequest, cfg: StoredOidcConfig): string {
  if (cfg.redirectUri) return cfg.redirectUri;
  const proto = request.protocol || 'https';
  const host = request.hostname || request.headers.host || 'localhost:8080';
  return `${proto}://${host}/api/auth/oidc/callback`;
}

function sanitizeOidcUsername(raw: string): string {
  const base = raw
    .toLowerCase()
    .replace(/@.*$/, '')
    .replace(/[^a-z0-9._-]/g, '_')
    .replace(/^[_.-]+|[_.-]+$/g, '')
    .slice(0, 28);
  return base.length >= 2 ? base : `user_${crypto.randomBytes(3).toString('hex')}`;
}

function decodeJwtPayload(jwt: string): Record<string, unknown> {
  try {
    const parts = jwt.split('.');
    if (parts.length < 2) return {};
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
  } catch {
    return {};
  }
}

function normalizeIssuer(iss: string): string {
  return iss.trim().replace(/\/+$/, '');
}

export function validateIdTokenClaims(
  claims: Record<string, unknown>,
  expectedIssuers: string[],
  clientId: string,
  expectedNonce: string,
  nowSec = Math.floor(Date.now() / 1000)
): { ok: true; sub: string; issuer: string } | { ok: false; error: string } {
  const rawIss = typeof claims.iss === 'string' ? normalizeIssuer(claims.iss) : '';
  const allowedIssuers = new Set(expectedIssuers.map(normalizeIssuer).filter(Boolean));
  if (!rawIss || !allowedIssuers.has(rawIss)) {
    return { ok: false, error: 'OIDC ID token issuer mismatch' };
  }

  const aud = claims.aud;
  const audValid =
    (typeof aud === 'string' && aud === clientId) ||
    (Array.isArray(aud) && aud.some((a) => a === clientId));
  if (!audValid) {
    return { ok: false, error: 'OIDC ID token audience mismatch' };
  }

  if (typeof claims.exp !== 'number' || claims.exp + 60 < nowSec) {
    return { ok: false, error: 'OIDC ID token is expired or missing exp claim' };
  }

  const rawNonce = typeof claims.nonce === 'string' ? claims.nonce : '';
  const nonceBuf = Buffer.from(rawNonce, 'utf8');
  const expectedBuf = Buffer.from(expectedNonce, 'utf8');
  if (
    !rawNonce ||
    nonceBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(nonceBuf, expectedBuf)
  ) {
    return { ok: false, error: 'OIDC ID token nonce mismatch' };
  }

  const sub = typeof claims.sub === 'string' ? claims.sub.trim() : '';
  if (!sub) {
    return { ok: false, error: 'OIDC ID token missing sub claim' };
  }

  return { ok: true, sub, issuer: rawIss };
}

async function fetchDiscovery(issuerUrl: string): Promise<{
  issuer?: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
}> {
  const base = normalizeIssuer(issuerUrl);
  const res = await fetch(`${base}/.well-known/openid-configuration`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`OIDC discovery failed (HTTP ${res.status})`);
  }
  const doc = (await res.json()) as {
    issuer?: string;
    authorization_endpoint?: string;
    token_endpoint?: string;
    userinfo_endpoint?: string;
  };
  if (!doc.authorization_endpoint || !doc.token_endpoint) {
    throw new Error('OIDC discovery document missing required endpoints');
  }
  if (!isValidOidcUrl(doc.authorization_endpoint) || !isValidOidcUrl(doc.token_endpoint)) {
    throw new Error('OIDC discovery returned non-HTTPS endpoints');
  }
  if (doc.userinfo_endpoint && !isValidOidcUrl(doc.userinfo_endpoint)) {
    throw new Error('OIDC discovery returned a non-HTTPS userinfo endpoint');
  }
  return {
    issuer: doc.issuer,
    authorization_endpoint: doc.authorization_endpoint,
    token_endpoint: doc.token_endpoint,
    userinfo_endpoint: doc.userinfo_endpoint,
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

export function registerOidcRoutes(app: FastifyInstance, db: DatabaseSync, config: AppConfig) {
  const requireAuth = makeRequireAuth(db, config);
  const adminOnly = [requireAuth, requireRole(['admin'])];

  // Public endpoint used by LoginPage to decide whether to render the SSO button
  app.get('/api/auth/oidc/config', async () => {
    const cfg = loadOidcConfig(db);
    return {
      enabled: cfg.enabled && Boolean(cfg.issuerUrl) && Boolean(cfg.clientId),
      providerName: cfg.providerName || 'Single Sign-On',
    };
  });

  app.get('/api/settings/oidc', { preHandler: adminOnly }, async () => {
    const cfg = loadOidcConfig(db);
    return { oidc: sanitizeOidcConfig(cfg) };
  });

  app.put<{
    Body: {
      enabled?: boolean;
      providerName?: string;
      issuerUrl?: string;
      clientId?: string;
      clientSecret?: string;
      clearClientSecret?: boolean;
      redirectUri?: string;
      scopes?: string;
      autoProvision?: boolean;
      defaultRole?: UserRole;
      adminGroup?: string;
      groupsClaim?: string;
    };
  }>('/api/settings/oidc', { preHandler: adminOnly }, async (request, reply) => {
    const current = loadOidcConfig(db);
    const body = request.body ?? {};

    const enabled = body.enabled !== undefined ? Boolean(body.enabled) : current.enabled;
    const providerName =
      (body.providerName !== undefined ? strField(body.providerName) : current.providerName) ||
      'Single Sign-On';
    const issuerUrl = normalizeIssuer(
      body.issuerUrl !== undefined ? strField(body.issuerUrl) : current.issuerUrl
    );
    const clientId = body.clientId !== undefined ? strField(body.clientId) : current.clientId;
    const redirectUri =
      body.redirectUri !== undefined ? strField(body.redirectUri) : current.redirectUri;
    const scopes =
      (body.scopes !== undefined ? strField(body.scopes) : current.scopes) ||
      'openid profile email';
    const autoProvision =
      body.autoProvision !== undefined ? Boolean(body.autoProvision) : current.autoProvision;
    const defaultRole = body.defaultRole ?? current.defaultRole;
    const adminGroup =
      body.adminGroup !== undefined ? strField(body.adminGroup) : current.adminGroup;
    const groupsClaim =
      (body.groupsClaim !== undefined ? strField(body.groupsClaim) : current.groupsClaim) ||
      'groups';

    if (providerName.length > 80) {
      return reply.code(400).send({ error: 'Provider name must be 80 characters or fewer' });
    }
    if (!VALID_ROLES.includes(defaultRole)) {
      return reply.code(400).send({ error: 'Invalid default role' });
    }
    if (issuerUrl && !isValidOidcUrl(issuerUrl)) {
      return reply.code(400).send({ error: 'Issuer URL must use https:// (or localhost for dev)' });
    }
    if (redirectUri && !isValidOidcUrl(redirectUri)) {
      return reply
        .code(400)
        .send({ error: 'Redirect URI must use https:// (or localhost for dev)' });
    }
    if (enabled && (!issuerUrl || !clientId)) {
      return reply
        .code(400)
        .send({ error: 'Issuer URL and Client ID are required when OIDC is enabled' });
    }

    let clientSecretEnc = current.clientSecretEnc;
    const providedClientSecret = strField(body.clientSecret);
    if (body.clearClientSecret) {
      clientSecretEnc = null;
    } else if (providedClientSecret) {
      clientSecretEnc = encryptSecret(providedClientSecret, config.secretKey);
    }

    const nextCfg: StoredOidcConfig = {
      enabled,
      providerName,
      issuerUrl,
      clientId,
      clientSecretEnc,
      redirectUri,
      scopes,
      autoProvision,
      defaultRole,
      adminGroup,
      groupsClaim,
    };

    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ).run(OIDC_SETTINGS_KEY, JSON.stringify(nextCfg), nowIso);

    recordAuditLog(db, {
      userId: request.authUser!.id,
      username: request.authUser!.username,
      action: 'settings.oidc_update',
      target: 'oidc',
      method: 'PUT',
      status: 200,
      details: JSON.stringify({ enabled, providerName, issuerUrl, autoProvision, defaultRole }),
      ip: request.ip,
    });

    return { oidc: sanitizeOidcConfig(nextCfg) };
  });

  async function startOidcAuthFlow(
    request: FastifyRequest,
    reply: import('fastify').FastifyReply,
    linkUserId?: string
  ) {
    const cfg = loadOidcConfig(db);
    if (!cfg.enabled || !cfg.issuerUrl || !cfg.clientId) {
      const target = linkUserId ? '/settings?error=OIDC+is+not+configured' : '/login?error=OIDC+is+not+configured';
      return reply.redirect(target);
    }

    try {
      const discovery = await fetchDiscovery(cfg.issuerUrl);
      const state = crypto.randomBytes(24).toString('base64url');
      const nonce = crypto.randomBytes(24).toString('base64url');
      const { codeVerifier, codeChallenge } = generatePkcePair();
      const signedState = signOidcStateToken(
        { state, codeVerifier, nonce, ...(linkUserId ? { linkUserId } : {}) },
        config.secretKey,
        600
      );

      reply.setCookie(OIDC_STATE_COOKIE, signedState, {
        path: '/api/auth/oidc',
        httpOnly: true,
        sameSite: 'lax',
        secure: isSecureCookieRequest(request, config),
        maxAge: 600,
      });

      const authUrl = new URL(discovery.authorization_endpoint);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('client_id', cfg.clientId);
      authUrl.searchParams.set('redirect_uri', resolveCallbackUri(request, cfg));
      authUrl.searchParams.set('scope', cfg.scopes);
      authUrl.searchParams.set('state', state);
      authUrl.searchParams.set('nonce', nonce);
      authUrl.searchParams.set('code_challenge', codeChallenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');

      return reply.redirect(authUrl.toString());
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start OIDC login';
      const target = linkUserId ? '/settings' : '/login';
      return reply.redirect(`${target}?error=${encodeURIComponent(msg)}`);
    }
  }

  app.get('/api/auth/oidc/login', async (request, reply) => {
    return startOidcAuthFlow(request, reply);
  });

  // Explicit authenticated account-linking flow (prevents unverified email/username account takeover)
  app.get('/api/auth/oidc/link', { preHandler: [requireAuth] }, async (request, reply) => {
    return startOidcAuthFlow(request, reply, request.authUser!.id);
  });

  app.post('/api/auth/oidc/unlink', { preHandler: [requireAuth] }, async (request) => {
    const authUser = request.authUser!;
    db.prepare(
      'UPDATE users SET oidc_issuer = NULL, oidc_subject = NULL, updated_at = ? WHERE id = ?'
    ).run(new Date().toISOString(), authUser.id);

    recordAuditLog(db, {
      userId: authUser.id,
      username: authUser.username,
      action: 'auth.oidc_unlink',
      target: `user:${authUser.username}`,
      method: 'POST',
      status: 200,
      ip: request.ip,
    });

    return { ok: true };
  });

  app.get<{
    Querystring: { code?: string; state?: string; error?: string; error_description?: string };
  }>('/api/auth/oidc/callback', async (request, reply) => {
    reply.clearCookie(OIDC_STATE_COOKIE, {
      path: '/api/auth/oidc',
      httpOnly: true,
      sameSite: 'lax',
      secure: isSecureCookieRequest(request, config),
    });

    if (request.query.error) {
      const msg = request.query.error_description || request.query.error;
      return reply.redirect(`/login?error=${encodeURIComponent(msg)}`);
    }

    const cfg = loadOidcConfig(db);
    if (!cfg.enabled || !cfg.issuerUrl || !cfg.clientId) {
      return reply.redirect('/login?error=OIDC+is+not+configured');
    }

    const code = strField(request.query.code);
    const state = strField(request.query.state);
    const stateCookie = request.cookies?.[OIDC_STATE_COOKIE];

    if (!code || !state || !stateCookie) {
      return reply.redirect('/login?error=Missing+OIDC+state+or+authorization+code');
    }

    const verifiedState = verifyOidcStateToken(stateCookie, config.secretKey);
    if (!verifiedState) {
      return reply.redirect('/login?error=OIDC+session+expired.+Please+try+again.');
    }

    const stateBuf = Buffer.from(state, 'utf8');
    const expectedBuf = Buffer.from(verifiedState.state, 'utf8');
    if (stateBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(stateBuf, expectedBuf)) {
      return reply.redirect('/login?error=Invalid+OIDC+state+parameter');
    }

    const errorTarget = verifiedState.linkUserId ? '/settings' : '/login';

    try {
      const discovery = await fetchDiscovery(cfg.issuerUrl);
      const tokenParams = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: resolveCallbackUri(request, cfg),
        client_id: cfg.clientId,
        code_verifier: verifiedState.codeVerifier,
      });

      if (cfg.clientSecretEnc) {
        tokenParams.set('client_secret', decryptSecret(cfg.clientSecretEnc, config.secretKey));
      }

      const tokenRes = await fetch(discovery.token_endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: tokenParams.toString(),
        signal: AbortSignal.timeout(10_000),
      });

      if (!tokenRes.ok) {
        throw new Error(`OIDC token exchange failed (HTTP ${tokenRes.status})`);
      }

      const tokenData = (await tokenRes.json()) as {
        access_token?: string;
        id_token?: string;
      };

      if (!tokenData.id_token) {
        throw new Error('OIDC provider did not return an id_token');
      }

      const idTokenClaims = decodeJwtPayload(tokenData.id_token);
      const idCheck = validateIdTokenClaims(
        idTokenClaims,
        [cfg.issuerUrl, discovery.issuer ?? ''],
        cfg.clientId,
        verifiedState.nonce
      );
      if (!idCheck.ok) {
        return reply.redirect(`${errorTarget}?error=${encodeURIComponent(idCheck.error)}`);
      }

      let claims: Record<string, unknown> = { ...idTokenClaims };

      if (discovery.userinfo_endpoint && tokenData.access_token) {
        const uiRes = await fetch(discovery.userinfo_endpoint, {
          headers: {
            Authorization: `Bearer ${tokenData.access_token}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(10_000),
        });
        if (uiRes.ok) {
          const uiClaims = (await uiRes.json()) as Record<string, unknown>;
          // Per OIDC Core 5.3.2, userinfo sub MUST match id_token sub when present
          if (typeof uiClaims.sub === 'string' && uiClaims.sub !== idCheck.sub) {
            return reply.redirect(
              `${errorTarget}?error=${encodeURIComponent('OIDC userinfo subject mismatch')}`
            );
          }
          claims = { ...claims, ...uiClaims };
        }
      }

      const oidcIssuer = idCheck.issuer;
      const oidcSub = idCheck.sub;
      const nowIso = new Date().toISOString();

      // Explicit authenticated account-linking mode
      if (verifiedState.linkUserId) {
        const currentUser = authenticateRequest(request, db, config);
        if (!currentUser || currentUser.id !== verifiedState.linkUserId) {
          return reply.redirect('/login?error=Session+changed+during+OIDC+account+linking');
        }

        const alreadyBound = db
          .prepare('SELECT id FROM users WHERE oidc_issuer = ? AND oidc_subject = ? LIMIT 1')
          .get(oidcIssuer, oidcSub) as { id: string } | undefined;

        if (alreadyBound && alreadyBound.id !== currentUser.id) {
          return reply.redirect(
            '/settings?error=This+SSO+identity+is+already+linked+to+another+Vex+account'
          );
        }

        db.prepare(
          'UPDATE users SET oidc_issuer = ?, oidc_subject = ?, updated_at = ? WHERE id = ?'
        ).run(oidcIssuer, oidcSub, nowIso, currentUser.id);

        recordAuditLog(db, {
          userId: currentUser.id,
          username: currentUser.username,
          action: 'auth.oidc_link',
          target: `user:${currentUser.username}`,
          method: 'GET',
          status: 200,
          ip: request.ip,
        });

        return reply.redirect('/settings?oidc=linked');
      }

      const emailVerified = claims.email_verified === true || claims.email_verified === 'true';
      const rawEmail = typeof claims.email === 'string' ? claims.email.trim() : '';
      const verifiedEmail = emailVerified ? rawEmail : '';
      const preferredUsername =
        typeof claims.preferred_username === 'string'
          ? claims.preferred_username.trim()
          : typeof claims.nickname === 'string'
            ? claims.nickname.trim()
            : '';
      const displayName =
        typeof claims.name === 'string' && claims.name.trim()
          ? claims.name.trim()
          : preferredUsername || verifiedEmail || oidcSub;

      // Check admin group membership
      let isAdminGroupMember = false;
      if (cfg.adminGroup) {
        const rawGroups = claims[cfg.groupsClaim];
        if (Array.isArray(rawGroups)) {
          isAdminGroupMember = rawGroups.map((g) => String(g)).includes(cfg.adminGroup);
        } else if (typeof rawGroups === 'string') {
          isAdminGroupMember = rawGroups
            .split(/[\s,]+/)
            .map((g) => g.trim())
            .includes(cfg.adminGroup);
        }
      }

      // Match existing user STRICTLY by immutable (oidc_issuer, oidc_subject) pair
      let user = db
        .prepare('SELECT * FROM users WHERE oidc_issuer = ? AND oidc_subject = ? LIMIT 1')
        .get(oidcIssuer, oidcSub) as UserRow | undefined;

      if (!user) {
        if (!cfg.autoProvision) {
          return reply.redirect(
            '/login?error=No+linked+Vex+account+found.+Sign+in+locally+and+link+SSO+in+Settings,+or+enable+auto-provisioning.'
          );
        }

        const baseName = sanitizeOidcUsername(preferredUsername || verifiedEmail || oidcSub);
        let candidate = baseName;
        let suffix = 1;
        while (db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)').get(candidate)) {
          candidate = `${baseName.slice(0, 24)}_${suffix++}`;
        }

        const newId = crypto.randomUUID();
        const assignedRole: UserRole = isAdminGroupMember ? 'admin' : cfg.defaultRole;
        const randomPassword = crypto.randomBytes(32).toString('base64url');
        const pwHash = await hashPassword(randomPassword);

        db.prepare(
          `INSERT INTO users (id, username, display_name, email, password_hash, role, enabled, must_change_password, token_version, oidc_issuer, oidc_subject, created_at, updated_at, last_login_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, 0, 1, ?, ?, ?, ?, ?)`
        ).run(
          newId,
          candidate,
          displayName || candidate,
          verifiedEmail,
          pwHash,
          assignedRole,
          oidcIssuer,
          oidcSub,
          nowIso,
          nowIso,
          nowIso
        );

        user = db.prepare('SELECT * FROM users WHERE id = ?').get(newId) as unknown as UserRow;

        recordAuditLog(db, {
          userId: user.id,
          username: user.username,
          action: 'user.oidc_provision',
          target: `user:${user.username}`,
          method: 'GET',
          status: 201,
          details: JSON.stringify({ role: assignedRole }),
          ip: request.ip,
        });
      } else {
        if (user.enabled !== 1) {
          return reply.redirect('/login?error=This+account+is+disabled');
        }

        // Bidirectional role sync when adminGroup is configured
        let nextRole: UserRole = user.role;
        if (cfg.adminGroup) {
          if (isAdminGroupMember) {
            nextRole = 'admin';
          } else if (user.role === 'admin' && countActiveAdmins(db, user.id) > 0) {
            nextRole = cfg.defaultRole;
          }
        }

        const roleChanged = nextRole !== user.role;
        const nextTokenVersion = roleChanged ? user.token_version + 1 : user.token_version;

        db.prepare(
          'UPDATE users SET role = ?, token_version = ?, last_login_at = ?, updated_at = ? WHERE id = ?'
        ).run(nextRole, nextTokenVersion, nowIso, nowIso, user.id);

        if (roleChanged) {
          revokeUserSessions(db, user.id);
        }

        user = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) as unknown as UserRow;
      }

      // Honor local TOTP 2FA even when signing in via OIDC
      if (user.totp_enabled === 1 && user.totp_secret_enc) {
        const challengeToken = signTotpChallengeToken(
          { sub: user.id, tv: user.token_version },
          config.secretKey
        );
        reply.setCookie(TOTP_CHALLENGE_COOKIE, challengeToken, {
          path: '/api/auth',
          httpOnly: true,
          sameSite: 'lax',
          secure: isSecureCookieRequest(request, config),
          maxAge: 300,
        });
        return reply.redirect('/login?totp=1');
      }

      const { token } = createSession(db, user, config, request.ip);
      setSessionCookie(reply, request, config, token);

      recordAuditLog(db, {
        userId: user.id,
        username: user.username,
        action: 'auth.login_oidc',
        target: 'vex',
        method: 'GET',
        status: 200,
        ip: request.ip,
      });

      return reply.redirect('/');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'OIDC authentication failed';
      return reply.redirect(`${errorTarget}?error=${encodeURIComponent(msg)}`);
    }
  });
}
