import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../index.js';
import {
  encryptSecret,
  generateTotpCode,
  generateTotpSecret,
  verifyTotpCode,
} from '../db/crypto.js';
import type { ClusterRow } from '../db/index.js';
import { canAccessPveRoute, isSensitiveReadPath } from '../routes/proxmox.js';
import { getClusterAuthHeader } from '../services/proxmox.js';

const TEST_SECRET = 'test-secret-key-for-vex-security-features';

describe('TOTP 2FA, Read-Only PVE Token, Sensitive GET RBAC & OIDC', () => {
  let tmpDir: string;
  let app: Awaited<ReturnType<typeof createApp>>['app'];

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vex-sec-feat-'));
    const created = await createApp({
      config: {
        dataDir: tmpDir,
        secretKey: TEST_SECRET,
        cookieSecure: false,
        adminUsername: 'admin',
        adminPassword: 'AdminPassword123!',
      },
      dbFileName: ':memory:',
    });
    app = created.app;
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function loginAs(username: string, password: string): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username, password },
    });
    expect(res.statusCode).toBe(200);
    return res.cookies.find((c) => c.name === 'vex_session')!.value;
  }

  it('generates and verifies RFC 6238 TOTP codes across adjacent time windows', () => {
    const secret = generateTotpSecret();
    const now = 1_700_000_000_000;
    const code = generateTotpCode(secret, now);
    expect(code).toMatch(/^\d{6}$/);
    expect(verifyTotpCode(secret, code, 1, now)).toBe(true);
    expect(verifyTotpCode(secret, code, 1, now + 30_000)).toBe(true);
    expect(verifyTotpCode(secret, code, 1, now - 30_000)).toBe(true);
    expect(verifyTotpCode(secret, code, 1, now + 120_000)).toBe(false);
    expect(verifyTotpCode(secret, '000000', 0, now)).toBe(code === '000000');
  });

  it('enforces full TOTP 2FA enrollment, two-step login, one-time recovery code, and disable/admin reset', async () => {
    const adminCookie = await loginAs('admin', 'AdminPassword123!');

    // Setup TOTP
    const setupRes = await app.inject({
      method: 'POST',
      url: '/api/auth/totp/setup',
      cookies: { vex_session: adminCookie },
    });
    expect(setupRes.statusCode).toBe(200);
    const { secret, otpauthUri } = setupRes.json() as { secret: string; otpauthUri: string };
    expect(secret.length).toBeGreaterThanOrEqual(24);
    expect(otpauthUri).toContain('otpauth://totp/');

    // Reject bad code during verify
    const badVerify = await app.inject({
      method: 'POST',
      url: '/api/auth/totp/verify',
      cookies: { vex_session: adminCookie },
      payload: { code: 'abcdef' },
    });
    expect(badVerify.statusCode).toBe(400);

    // Enable with valid TOTP code (using previous 30s window step so current step stays unused for login test)
    const verifyRes = await app.inject({
      method: 'POST',
      url: '/api/auth/totp/verify',
      cookies: { vex_session: adminCookie },
      payload: { code: generateTotpCode(secret, Date.now() - 30_000) },
    });
    expect(verifyRes.statusCode).toBe(200);
    const { recoveryCodes } = verifyRes.json() as { ok: boolean; recoveryCodes: string[] };
    expect(recoveryCodes).toHaveLength(8);

    // Password login now requires 2FA challenge instead of setting session cookie
    const step1 = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'AdminPassword123!' },
    });
    expect(step1.statusCode).toBe(200);
    expect(step1.cookies.find((c) => c.name === 'vex_session')).toBeUndefined();
    const { requiresTotp, challengeToken } = step1.json() as {
      requiresTotp: boolean;
      challengeToken: string;
    };
    expect(requiresTotp).toBe(true);
    expect(challengeToken).toBeTruthy();

    // Invalid TOTP code fails
    const badStep2 = await app.inject({
      method: 'POST',
      url: '/api/auth/login/totp',
      payload: { challengeToken, code: 'WRONG-CODE' },
    });
    expect(badStep2.statusCode).toBe(401);

    // Valid TOTP code completes login (current step)
    const goodStep2 = await app.inject({
      method: 'POST',
      url: '/api/auth/login/totp',
      payload: { challengeToken, code: generateTotpCode(secret) },
    });
    expect(goodStep2.statusCode).toBe(200);
    expect(goodStep2.json().user.totpEnabled).toBe(true);
    expect(goodStep2.cookies.find((c) => c.name === 'vex_session')).toBeTruthy();

    // Reusing the same challengeToken fails (single-use)
    const replayChallenge = await app.inject({
      method: 'POST',
      url: '/api/auth/login/totp',
      payload: { challengeToken, code: recoveryCodes[0] },
    });
    expect(replayChallenge.statusCode).toBe(401);

    // New login challenge: replaying the same TOTP step is rejected
    const step1b = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'AdminPassword123!' },
    });
    const challengeToken2 = step1b.json().challengeToken as string;
    const totpReplay = await app.inject({
      method: 'POST',
      url: '/api/auth/login/totp',
      payload: { challengeToken: challengeToken2, code: generateTotpCode(secret) },
    });
    expect(totpReplay.statusCode).toBe(401);

    // One-time recovery code works once and cannot be replayed
    const recLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login/totp',
      payload: { challengeToken: challengeToken2, code: recoveryCodes[0] },
    });
    expect(recLogin.statusCode).toBe(200);
    expect(recLogin.json().usedRecoveryCode).toBe(true);

    const step1c = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'AdminPassword123!' },
    });
    const recReplay = await app.inject({
      method: 'POST',
      url: '/api/auth/login/totp',
      payload: { challengeToken: step1c.json().challengeToken, code: recoveryCodes[0] },
    });
    expect(recReplay.statusCode).toBe(401);

    // Disable 2FA requires BOTH current password and valid TOTP/recovery code
    const activeCookie = goodStep2.cookies.find((c) => c.name === 'vex_session')!.value;
    const disableMissingCode = await app.inject({
      method: 'POST',
      url: '/api/auth/totp/disable',
      cookies: { vex_session: activeCookie },
      payload: { currentPassword: 'AdminPassword123!' },
    });
    expect(disableMissingCode.statusCode).toBe(400);

    const disableRes = await app.inject({
      method: 'POST',
      url: '/api/auth/totp/disable',
      cookies: { vex_session: activeCookie },
      payload: { currentPassword: 'AdminPassword123!', code: recoveryCodes[1] },
    });
    expect(disableRes.statusCode).toBe(200);

    // Normal 1-step login works again
    const normalLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'AdminPassword123!' },
    });
    expect(normalLogin.statusCode).toBe(200);
    expect(normalLogin.json().user.totpEnabled).toBe(false);
    expect(normalLogin.cookies.find((c) => c.name === 'vex_session')).toBeTruthy();
  });

  it('allows admin to reset another user 2FA and revokes their existing session', async () => {
    const adminCookie = await loginAs('admin', 'AdminPassword123!');

    const createUser = await app.inject({
      method: 'POST',
      url: '/api/users',
      cookies: { vex_session: adminCookie },
      payload: { username: 'alice', password: 'AlicePassword123!', role: 'operator' },
    });
    const aliceId = createUser.json().user.id as string;
    const aliceCookie = await loginAs('alice', 'AlicePassword123!');

    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/totp/setup',
      cookies: { vex_session: aliceCookie },
    });
    const { secret } = setup.json() as { secret: string };

    await app.inject({
      method: 'POST',
      url: '/api/auth/totp/verify',
      cookies: { vex_session: aliceCookie },
      payload: { code: generateTotpCode(secret) },
    });

    const resetRes = await app.inject({
      method: 'PATCH',
      url: `/api/users/${aliceId}`,
      cookies: { vex_session: adminCookie },
      payload: { resetTotp: true },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.json().user.totpEnabled).toBe(false);

    // Alice's previous session cookie was revoked
    const meRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { vex_session: aliceCookie },
    });
    expect(meRes.statusCode).toBe(401);
  });

  it('stores read-only PVE token securely without leaking secrets and selects RO token for viewers', async () => {
    const adminCookie = await loginAs('admin', 'AdminPassword123!');

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/clusters',
      cookies: { vex_session: adminCookie },
      payload: {
        name: 'pve01',
        host: '192.0.2.10',
        port: 8006,
        tokenId: 'root@pam!vex',
        tokenSecret: 'primary-admin-secret',
        roTokenId: 'auditor@pve!vex-ro',
        roTokenSecret: 'readonly-auditor-secret',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const body = createRes.json();
    expect(body.cluster.roTokenId).toBe('auditor@pve!vex-ro');
    expect(body.cluster.hasRoToken).toBe(true);
    expect(JSON.stringify(body)).not.toContain('primary-admin-secret');
    expect(JSON.stringify(body)).not.toContain('readonly-auditor-secret');

    // Unit-check getClusterAuthHeader selection
    const mockRow: ClusterRow = {
      id: '1',
      name: 'pve01',
      host: '192.0.2.10',
      port: 8006,
      token_id: 'root@pam!vex',
      token_secret_enc: encryptSecret('primary-admin-secret', TEST_SECRET),
      op_token_id: null,
      op_token_secret_enc: null,
      ro_token_id: 'auditor@pve!vex-ro',
      ro_token_secret_enc: encryptSecret('readonly-auditor-secret', TEST_SECRET),
      pam_username: null,
      pam_password_enc: null,
      ssh_username: null,
      ssh_port: 22,
      ssh_private_key_enc: null,
      verify_ssl: 0,
      is_default: 1,
      created_at: '',
      updated_at: '',
    };
    expect(getClusterAuthHeader(mockRow, TEST_SECRET, false)).toBe(
      'PVEAPIToken=root@pam!vex=primary-admin-secret'
    );
    expect(getClusterAuthHeader(mockRow, TEST_SECRET, true)).toBe(
      'PVEAPIToken=auditor@pve!vex-ro=readonly-auditor-secret'
    );

    // Clear RO token via PATCH
    const clearRes = await app.inject({
      method: 'PATCH',
      url: `/api/clusters/${body.cluster.id}`,
      cookies: { vex_session: adminCookie },
      payload: { clearRoToken: true },
    });
    expect(clearRes.statusCode).toBe(200);
    expect(clearRes.json().cluster.hasRoToken).toBe(false);
    expect(clearRes.json().cluster.roTokenId).toBeNull();
  });

  it('blocks sensitive Proxmox GET endpoints for viewer and operator roles', async () => {
    expect(isSensitiveReadPath('/access/users', 'viewer')).toBe(true);
    expect(isSensitiveReadPath('/access/acl', 'operator')).toBe(true);
    expect(isSensitiveReadPath('/cluster/config/join', 'viewer')).toBe(true);
    expect(isSensitiveReadPath('/nodes/pve01/syslog', 'viewer')).toBe(true);
    expect(isSensitiveReadPath('/nodes/pve01/journal', 'viewer')).toBe(true);
    expect(isSensitiveReadPath('/nodes/pve01/config', 'viewer')).toBe(true);
    expect(isSensitiveReadPath('/nodes/pve01/hosts', 'viewer')).toBe(true);
    expect(isSensitiveReadPath('/storage', 'viewer')).toBe(true);

    // Allowed reads
    expect(canAccessPveRoute('viewer', 'GET', '/cluster/resources')).toBe(true);
    expect(canAccessPveRoute('viewer', 'GET', '/nodes/pve01/storage/local/content')).toBe(true);
    expect(canAccessPveRoute('admin', 'GET', '/access/users')).toBe(true);
    expect(canAccessPveRoute('admin', 'GET', '/storage')).toBe(true);

    // Live HTTP verification
    const adminCookie = await loginAs('admin', 'AdminPassword123!');
    await app.inject({
      method: 'POST',
      url: '/api/clusters',
      cookies: { vex_session: adminCookie },
      payload: {
        name: 'pve01',
        host: '192.0.2.10',
        tokenId: 'root@pam!vex',
        tokenSecret: 'secret',
      },
    });
    await app.inject({
      method: 'POST',
      url: '/api/users',
      cookies: { vex_session: adminCookie },
      payload: { username: 'viewer1', password: 'ViewerPassword123!', role: 'viewer' },
    });
    const viewerCookie = await loginAs('viewer1', 'ViewerPassword123!');

    for (const blockedPath of [
      '/access/users',
      '/cluster/config',
      '/nodes/pve01/syslog',
      '/nodes/pve01/hosts',
      '/storage',
    ]) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/pve/default${blockedPath}`,
        cookies: { vex_session: viewerCookie },
      });
      expect(res.statusCode).toBe(403);
    }
  });

  it('manages OIDC settings securely without exposing client secret', async () => {
    // Initially disabled publicly
    const pubBefore = await app.inject({ method: 'GET', url: '/api/auth/oidc/config' });
    expect(pubBefore.statusCode).toBe(200);
    expect(pubBefore.json().enabled).toBe(false);

    const adminCookie = await loginAs('admin', 'AdminPassword123!');
    const updateRes = await app.inject({
      method: 'PUT',
      url: '/api/settings/oidc',
      cookies: { vex_session: adminCookie },
      payload: {
        enabled: true,
        providerName: 'Authentik',
        issuerUrl: 'https://sso.example.internal/application/o/vex/',
        clientId: 'vex-client-id',
        clientSecret: 'super-secret-oidc-key',
        autoProvision: true,
        defaultRole: 'operator',
        adminGroup: 'proxmox-admins',
      },
    });
    expect(updateRes.statusCode).toBe(200);
    const saved = updateRes.json().oidc;
    expect(saved.enabled).toBe(true);
    expect(saved.providerName).toBe('Authentik');
    expect(saved.issuerUrl).toBe('https://sso.example.internal/application/o/vex');
    expect(saved.hasClientSecret).toBe(true);
    expect(JSON.stringify(saved)).not.toContain('super-secret-oidc-key');

    const pubAfter = await app.inject({ method: 'GET', url: '/api/auth/oidc/config' });
    expect(pubAfter.statusCode).toBe(200);
    expect(pubAfter.json()).toEqual({ enabled: true, providerName: 'Authentik' });
  });

  it('restricts node APT upgrade terminal sessions to admins and validates cmd parameter', async () => {
    const adminCookie = await loginAs('admin', 'AdminPassword123!');
    await app.inject({
      method: 'POST',
      url: '/api/clusters',
      cookies: { vex_session: adminCookie },
      payload: {
        name: 'pve01',
        host: '192.0.2.10',
        tokenId: 'root@pam!vex',
        tokenSecret: 'secret',
      },
    });
    await app.inject({
      method: 'POST',
      url: '/api/users',
      cookies: { vex_session: adminCookie },
      payload: { username: 'op1', password: 'OperatorPassword123!', role: 'operator' },
    });
    const opCookie = await loginAs('op1', 'OperatorPassword123!');

    // Operator cannot launch upgrade terminal
    const opUpgrade = await app.inject({
      method: 'POST',
      url: '/api/pve/default/console/term',
      cookies: { vex_session: opCookie },
      payload: { node: 'pve01', type: 'node', cmd: 'upgrade' },
    });
    expect(opUpgrade.statusCode).toBe(403);

    // Reject arbitrary command injection
    const badCmd = await app.inject({
      method: 'POST',
      url: '/api/pve/default/console/term',
      cookies: { vex_session: adminCookie },
      payload: { node: 'pve01', type: 'node', cmd: 'rm -rf /' },
    });
    expect(badCmd.statusCode).toBe(400);

    // Reject cmd=upgrade on non-node targets
    const guestUpgrade = await app.inject({
      method: 'POST',
      url: '/api/pve/default/console/term',
      cookies: { vex_session: adminCookie },
      payload: { node: 'pve01', type: 'qemu', vmid: 100, cmd: 'upgrade' },
    });
    expect(guestUpgrade.statusCode).toBe(400);
  });

  it('stores optional PAM credentials encrypted at rest without leaking password and supports clearing', async () => {
    const adminCookie = await loginAs('admin', 'AdminPassword123!');

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/clusters',
      cookies: { vex_session: adminCookie },
      payload: {
        name: 'pve01',
        host: '192.0.2.10',
        tokenId: 'root@pam!vex',
        tokenSecret: 'token-secret',
        pamUsername: 'root@pam',
        pamPassword: 'SuperSecretPamPassword!',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json().cluster;
    expect(created.pamUsername).toBe('root@pam');
    expect(created.hasPamAuth).toBe(true);
    expect(JSON.stringify(createRes.json())).not.toContain('SuperSecretPamPassword!');

    // Clear PAM credentials via PATCH
    const clearRes = await app.inject({
      method: 'PATCH',
      url: `/api/clusters/${created.id}`,
      cookies: { vex_session: adminCookie },
      payload: { clearPamAuth: true },
    });
    expect(clearRes.statusCode).toBe(200);
    expect(clearRes.json().cluster.hasPamAuth).toBe(false);
    expect(clearRes.json().cluster.pamUsername).toBeNull();
  });
});
