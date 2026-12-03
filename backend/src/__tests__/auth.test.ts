import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../index.js';
import {
  decryptSecret,
  encryptSecret,
  hashPassword,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from '../db/crypto.js';

describe('Crypto helpers', () => {
  it('hashes and verifies passwords with async scrypt', async () => {
    const hash = await hashPassword('SuperSecretPass123!');
    expect(await verifyPassword('SuperSecretPass123!', hash)).toBe(true);
    expect(await verifyPassword('WrongPass', hash)).toBe(false);
  });

  it('encrypts and decrypts secrets with AES-256-GCM (HKDF v2)', () => {
    const key = '0123456789abcdef0123456789abcdef';
    const enc = encryptSecret('pve-token-secret-value', key);
    expect(enc.startsWith('v2:')).toBe(true);
    expect(enc).not.toContain('pve-token-secret-value');
    expect(decryptSecret(enc, key)).toBe('pve-token-secret-value');
  });

  it('signs and verifies JWT session tokens with sid, token version and algorithm check', () => {
    const key = 'test-secret-key-at-least-16-chars';
    const token = signSessionToken(
      { sid: 's1', sub: 'u1', username: 'admin', role: 'admin', tv: 1 },
      key,
      60
    );
    const decoded = verifySessionToken(token, key);
    expect(decoded?.sid).toBe('s1');
    expect(decoded?.username).toBe('admin');
    expect(decoded?.role).toBe('admin');
    expect(decoded?.tv).toBe(1);
    expect(verifySessionToken(token + 'x', key)).toBeNull();
  });
});

describe('Auth & User Management API', () => {
  let tmpDir: string;
  let app: Awaited<ReturnType<typeof createApp>>['app'];
  let initialPassword: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vex-test-'));
    const created = await createApp({
      config: {
        dataDir: tmpDir,
        secretKey: 'test-secret-key-for-vex-integration-tests',
        cookieSecure: false,
        adminUsername: 'admin',
        adminPassword: null,
      },
      dbFileName: ':memory:',
    });
    app = created.app;
    initialPassword = created.db.initialAdminPassword!;
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('seeds default admin with random password, blocks API until password changed, and rotates session cookie', async () => {
    expect(initialPassword).toBeTruthy();
    expect(initialPassword).not.toBe('admin');
    expect(initialPassword.length).toBeGreaterThanOrEqual(16);

    const badDefault = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'admin' },
    });
    expect(badDefault.statusCode).toBe(401);

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: initialPassword },
    });

    expect(loginRes.statusCode).toBe(200);
    const body = loginRes.json();
    expect(body.user.username).toBe('admin');
    expect(body.user.role).toBe('admin');
    expect(body.user.mustChangePassword).toBe(true);

    const oldCookie = loginRes.cookies.find((c) => c.name === 'vex_session')!.value;
    expect(oldCookie).toBeTruthy();

    // Protected endpoints must reject until password is changed
    const blockedRes = await app.inject({
      method: 'GET',
      url: '/api/users',
      cookies: { vex_session: oldCookie },
    });
    expect(blockedRes.statusCode).toBe(403);
    expect(blockedRes.json().code).toBe('PASSWORD_CHANGE_REQUIRED');

    // Change password returns a rotated fresh cookie and revokes the old cookie
    const changeRes = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      cookies: { vex_session: oldCookie },
      payload: { currentPassword: initialPassword, newPassword: 'NewStrongPassword123!' },
    });
    expect(changeRes.statusCode).toBe(200);
    const newCookie = changeRes.cookies.find((c) => c.name === 'vex_session')!.value;
    expect(newCookie).toBeTruthy();
    expect(newCookie).not.toBe(oldCookie);

    // Old cookie is now invalidated by token_version bump
    const oldMeRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { vex_session: oldCookie },
    });
    expect(oldMeRes.statusCode).toBe(401);

    // Fresh cookie succeeds and clears mustChangePassword
    const meRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { vex_session: newCookie },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().user.mustChangePassword).toBe(false);
  });

  it('allows admin to create, update, and delete users while protecting the last admin', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: initialPassword },
    });
    const initialCookie = loginRes.cookies.find((c) => c.name === 'vex_session')!.value;

    const changeRes = await app.inject({
      method: 'POST',
      url: '/api/auth/change-password',
      cookies: { vex_session: initialCookie },
      payload: { currentPassword: initialPassword, newPassword: 'AdminStrongPassword123!' },
    });
    const adminCookie = changeRes.cookies.find((c) => c.name === 'vex_session')!.value;

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/users',
      cookies: { vex_session: adminCookie },
    });
    expect(listRes.statusCode).toBe(200);
    const adminId = listRes.json().users[0].id;

    // Cannot demote last admin
    const demoteRes = await app.inject({
      method: 'PATCH',
      url: `/api/users/${adminId}`,
      cookies: { vex_session: adminCookie },
      payload: { role: 'viewer' },
    });
    expect(demoteRes.statusCode).toBe(400);

    // Create an operator user
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/users',
      cookies: { vex_session: adminCookie },
      payload: {
        username: 'ops1',
        displayName: 'Operator One',
        password: 'OperatorPass123!',
        role: 'operator',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const opsId = createRes.json().user.id;

    // Operator cannot access /api/users
    const opsLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'ops1', password: 'OperatorPass123!' },
    });
    const opsCookie = opsLogin.cookies.find((c) => c.name === 'vex_session')!.value;

    const forbiddenUsers = await app.inject({
      method: 'GET',
      url: '/api/users',
      cookies: { vex_session: opsCookie },
    });
    expect(forbiddenUsers.statusCode).toBe(403);

    // Admin resetting operator's password immediately invalidates existing operator session
    const resetRes = await app.inject({
      method: 'PATCH',
      url: `/api/users/${opsId}`,
      cookies: { vex_session: adminCookie },
      payload: { password: 'ResetOperatorPass456!' },
    });
    expect(resetRes.statusCode).toBe(200);

    const revokedOpsMe = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { vex_session: opsCookie },
    });
    expect(revokedOpsMe.statusCode).toBe(401);

    // Admin can delete operator
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/users/${opsId}`,
      cookies: { vex_session: adminCookie },
    });
    expect(delRes.statusCode).toBe(200);
  });
});
