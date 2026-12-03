import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createApp } from '../index.js';
import {
  decryptSecret,
  encryptSecret,
  SecretDecryptionError,
  verifyAndConsumeRecoveryCode,
} from '../db/crypto.js';
import type { ClusterRow } from '../db/index.js';
import { canAccessPveRoute, sanitizeOperatorMutationBody } from '../routes/proxmox.js';
import { isValidOidcUrl, validateIdTokenClaims } from '../routes/oidc.js';
import { canonicalizePvePath, getClusterAuthHeader, ProxmoxApiError } from '../services/proxmox.js';
import {
  clearClusterSshHostKeys,
  listClusterSshHostKeys,
  resolveSshCredentials,
  verifyOrPinSshHostKey,
} from '../services/temperature.js';

const TEST_SECRET = 'test-secret-key-for-vex-hardening-suite-0123456789';

describe('Code Review Security Hardening (v1.5.0)', () => {
  let tmpDir: string;
  let app: Awaited<ReturnType<typeof createApp>>['app'];
  let db: Awaited<ReturnType<typeof createApp>>['db'];

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vex-harden-'));
    const created = await createApp({
      config: {
        dataDir: tmpDir,
        secretKey: TEST_SECRET,
        cookieSecure: false,
        trustProxy: false,
        adminUsername: 'admin',
        adminPassword: 'AdminPassword123!',
      },
      dbFileName: ':memory:',
    });
    app = created.app;
    db = created.db;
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

  it('closes percent-encoding RBAC bypasses and enforces explicit GET allow-lists', () => {
    // Percent-encoded bypass attempts reported in code review
    expect(canAccessPveRoute('viewer', 'GET', '/acc%65ss/users')).toBe(false);
    expect(canAccessPveRoute('operator', 'GET', '/cluster/c%6Fnfig/nodes')).toBe(false);
    expect(canAccessPveRoute('viewer', 'GET', '/nodes/pve/sysl%6Fg')).toBe(false);
    expect(canAccessPveRoute('viewer', 'GET', '/st%6Frage')).toBe(false);
    expect(canAccessPveRoute('viewer', 'GET', '/access%2Fusers')).toBe(false);
    expect(canonicalizePvePath('/acc%2565ss/users')).toBeNull();

    // Default-deny GET endpoints (previously open under deny-list)
    expect(canAccessPveRoute('viewer', 'GET', '/nodes/pve01/qemu/100/agent/file-read')).toBe(false);
    expect(canAccessPveRoute('operator', 'GET', '/nodes/pve01/qemu/100/agent/file-read')).toBe(false);
    expect(canAccessPveRoute('viewer', 'GET', '/nodes/pve01/scan/nfs')).toBe(false);
    expect(canAccessPveRoute('viewer', 'GET', '/nodes/pve01/tasks/UPID:pve01:1/log')).toBe(false);
    expect(canAccessPveRoute('operator', 'GET', '/nodes/pve01/tasks/UPID:pve01:1/log')).toBe(true);

    // Legitimate encoded storage volume IDs still work for admin
    const vol = canonicalizePvePath('/nodes/pve01/storage/local/content/local%3Aiso%2Fubuntu.iso');
    expect(vol?.encodedPath).toBe('/nodes/pve01/storage/local/content/local%3Aiso%2Fubuntu.iso');
    expect(canAccessPveRoute('admin', 'DELETE', vol!.encodedPath)).toBe(true);
    expect(canAccessPveRoute('operator', 'DELETE', vol!.encodedPath)).toBe(false);
  });

  it('fails closed for viewers when no read-only token is configured and selects operator token when configured', async () => {
    const baseCluster: ClusterRow = {
      id: 'c1',
      name: 'pve01',
      host: '192.0.2.10',
      port: 8006,
      token_id: 'vex-admin@pve!admin',
      token_secret_enc: encryptSecret('admin-secret', TEST_SECRET),
      op_token_id: null,
      op_token_secret_enc: null,
      ro_token_id: null,
      ro_token_secret_enc: null,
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

    // Viewer fails closed without RO token
    expect(() => getClusterAuthHeader(baseCluster, TEST_SECRET, 'viewer')).toThrow(ProxmoxApiError);

    // Operator uses dedicated op token when configured
    const withOpAndRo: ClusterRow = {
      ...baseCluster,
      op_token_id: 'vex-operator@pve!operator',
      op_token_secret_enc: encryptSecret('operator-secret', TEST_SECRET),
      ro_token_id: 'vex-viewer@pve!viewer',
      ro_token_secret_enc: encryptSecret('viewer-secret', TEST_SECRET),
    };
    expect(getClusterAuthHeader(withOpAndRo, TEST_SECRET, 'admin')).toBe(
      'PVEAPIToken=vex-admin@pve!admin=admin-secret'
    );
    expect(getClusterAuthHeader(withOpAndRo, TEST_SECRET, 'operator')).toBe(
      'PVEAPIToken=vex-operator@pve!operator=operator-secret'
    );
    expect(getClusterAuthHeader(withOpAndRo, TEST_SECRET, 'viewer')).toBe(
      'PVEAPIToken=vex-viewer@pve!viewer=viewer-secret'
    );

    // End-to-end HTTP check: viewer gets 403 when cluster has no RO token
    const adminCookie = await loginAs('admin', 'AdminPassword123!');
    await app.inject({
      method: 'POST',
      url: '/api/clusters',
      cookies: { vex_session: adminCookie },
      payload: {
        name: 'no-ro',
        host: '192.0.2.10',
        tokenId: 'vex-admin@pve!admin',
        tokenSecret: 'admin-secret',
      },
    });
    await app.inject({
      method: 'POST',
      url: '/api/users',
      cookies: { vex_session: adminCookie },
      payload: { username: 'v1', password: 'ViewerPassword123!', role: 'viewer' },
    });
    const viewerCookie = await loginAs('v1', 'ViewerPassword123!');

    const res = await app.inject({
      method: 'GET',
      url: '/api/pve/default/cluster/resources',
      cookies: { vex_session: viewerCookie },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toContain('Read-Only Proxmox API token');
  });

  it('blocks destructive operator vzdump parameters and allows safe single-guest backups', () => {
    const safe = sanitizeOperatorMutationBody('POST', '/nodes/pve01/vzdump', {
      vmid: 100,
      storage: 'local',
      mode: 'snapshot',
      compress: 'zstd',
    });
    expect(safe.ok).toBe(true);

    for (const badBody of [
      { vmid: 100, remove: 1 },
      { vmid: 100, 'prune-backups': 'keep-last=1' },
      { all: 1, storage: 'local' },
      { vmid: 100, script: '/tmp/evil.sh' },
      { vmid: 100, hookscript: 'local:snippets/evil.pl' },
      { storage: 'local' },
    ]) {
      const result = sanitizeOperatorMutationBody('POST', '/nodes/pve01/vzdump', badBody);
      expect(result.ok).toBe(false);
    }
  });

  it('enforces SSH key-only auth (never reusing PAM password) and pins/verifies SSH host keys', async () => {
    const adminCookie = await loginAs('admin', 'AdminPassword123!');
    const clusterRes = await app.inject({
      method: 'POST',
      url: '/api/clusters',
      cookies: { vex_session: adminCookie },
      payload: {
        name: 'ssh-test',
        host: '192.0.2.10',
        tokenId: 'vex-admin@pve!admin',
        tokenSecret: 'secret',
        pamUsername: 'root@pam',
        pamPassword: 'SuperSecretRootPassword!',
      },
    });
    const clusterId = clusterRes.json().cluster.id as string;
    const row = db.raw.prepare('SELECT * FROM clusters WHERE id = ?').get(clusterId) as unknown as ClusterRow;

    // PAM password is NEVER returned for SSH
    const creds = resolveSshCredentials(row, TEST_SECRET);
    expect(creds.mode).toBe('none');
    expect(creds.privateKey).toBeUndefined();

    // TOFU host key pinning & mismatch rejection
    const keyA = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from('key-material-A')]);
    const keyB = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from('key-material-B')]);

    const first = verifyOrPinSshHostKey(db.raw, clusterId, '192.0.2.10', 22, keyA);
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.newlyPinned).toBe(true);
      expect(first.keyType).toBe('ssh-ed25519');
      expect(first.fingerprint.startsWith('SHA256:')).toBe(true);
    }

    // Same key succeeds
    const second = verifyOrPinSshHostKey(db.raw, clusterId, '192.0.2.10', 22, keyA);
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.newlyPinned).toBe(false);

    // Different key is rejected
    const mismatch = verifyOrPinSshHostKey(db.raw, clusterId, '192.0.2.10', 22, keyB);
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.error).toContain('SSH host key mismatch');

    expect(listClusterSshHostKeys(db.raw, clusterId)).toHaveLength(1);

    // Admin can reset pinned keys via API
    const resetRes = await app.inject({
      method: 'DELETE',
      url: `/api/clusters/${clusterId}/ssh-host-keys`,
      cookies: { vex_session: adminCookie },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.json().cleared).toBe(1);
    expect(clearClusterSshHostKeys(db.raw, clusterId)).toBe(0);
  });

  it('requires re-entering credentials when changing cluster host, port, or disabling TLS verify', async () => {
    const adminCookie = await loginAs('admin', 'AdminPassword123!');
    const created = await app.inject({
      method: 'POST',
      url: '/api/clusters',
      cookies: { vex_session: adminCookie },
      payload: {
        name: 'prod',
        host: '192.0.2.10',
        port: 8006,
        tokenId: 'vex-admin@pve!admin',
        tokenSecret: 'admin-secret',
        roTokenId: 'vex-viewer@pve!viewer',
        roTokenSecret: 'viewer-secret',
        verifySsl: true,
      },
    });
    const clusterId = created.json().cluster.id as string;

    // Changing host without re-entering secrets fails
    const badHostChange = await app.inject({
      method: 'PATCH',
      url: `/api/clusters/${clusterId}`,
      cookies: { vex_session: adminCookie },
      payload: { host: '192.0.2.99' },
    });
    expect(badHostChange.statusCode).toBe(400);

    // Disabling verifySsl without re-entering secrets fails
    const badTlsDowngrade = await app.inject({
      method: 'PATCH',
      url: `/api/clusters/${clusterId}`,
      cookies: { vex_session: adminCookie },
      payload: { verifySsl: false },
    });
    expect(badTlsDowngrade.statusCode).toBe(400);

    // Re-entering both secrets allows the endpoint change
    const okHostChange = await app.inject({
      method: 'PATCH',
      url: `/api/clusters/${clusterId}`,
      cookies: { vex_session: adminCookie },
      payload: {
        host: '192.0.2.99',
        tokenSecret: 'new-admin-secret',
        roTokenSecret: 'new-viewer-secret',
      },
    });
    expect(okHostChange.statusCode).toBe(200);
    expect(okHostChange.json().cluster.host).toBe('192.0.2.99');
  });

  it('immediately revokes sessions server-side on logout and strips internal cluster details from non-admins', async () => {
    const adminCookie = await loginAs('admin', 'AdminPassword123!');
    await app.inject({
      method: 'POST',
      url: '/api/clusters',
      cookies: { vex_session: adminCookie },
      payload: {
        name: 'homelab',
        host: '192.0.2.10',
        port: 8006,
        tokenId: 'vex-admin@pve!admin',
        tokenSecret: 'secret',
        pamUsername: 'root@pam',
        pamPassword: 'pam-password',
      },
    });
    await app.inject({
      method: 'POST',
      url: '/api/users',
      cookies: { vex_session: adminCookie },
      payload: { username: 'viewer2', password: 'ViewerPassword123!', role: 'viewer' },
    });
    const viewerCookie = await loginAs('viewer2', 'ViewerPassword123!');

    // Non-admin GET /api/clusters hides host, tokenId, pamUsername
    const viewerClusters = await app.inject({
      method: 'GET',
      url: '/api/clusters',
      cookies: { vex_session: viewerCookie },
    });
    expect(viewerClusters.statusCode).toBe(200);
    const vc = viewerClusters.json().clusters[0];
    expect(vc.name).toBe('homelab');
    expect(vc.host).toBeUndefined();
    expect(vc.tokenId).toBeUndefined();
    expect(vc.pamUsername).toBeUndefined();

    // Logout immediately invalidates the cookie server-side
    const logoutRes = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { vex_session: viewerCookie },
    });
    expect(logoutRes.statusCode).toBe(200);

    const afterLogout = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { vex_session: viewerCookie },
    });
    expect(afterLogout.statusCode).toBe(401);
  });

  it('enforces per-account rate limiting independent of spoofed X-Forwarded-For headers', async () => {
    for (let i = 0; i < 15; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'x-forwarded-for': `203.0.113.${i + 1}` },
        payload: { username: 'admin', password: 'WrongPassword!' },
      });
      expect([401, 429]).toContain(res.statusCode);
    }

    // Even with a fresh spoofed IP, login is rate-limited
    const blocked = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-forwarded-for': '198.51.100.99' },
      payload: { username: 'admin', password: 'WrongPassword!' },
    });
    expect(blocked.statusCode).toBe(429);
  });

  it('validates OIDC HTTPS URLs and ID token claims (iss, aud, exp, nonce, sub)', async () => {
    expect(isValidOidcUrl('https://sso.example.com')).toBe(true);
    expect(isValidOidcUrl('http://localhost:9000')).toBe(true);
    expect(isValidOidcUrl('http://sso.example.com')).toBe(false);

    const now = Math.floor(Date.now() / 1000);
    const valid = validateIdTokenClaims(
      {
        iss: 'https://sso.example.com',
        aud: 'vex-client',
        sub: 'user-123',
        nonce: 'nonce-abc',
        exp: now + 300,
      },
      ['https://sso.example.com'],
      'vex-client',
      'nonce-abc',
      now
    );
    expect(valid.ok).toBe(true);

    // Wrong aud rejected
    expect(
      validateIdTokenClaims(
        { iss: 'https://sso.example.com', aud: 'other-client', sub: 'u', nonce: 'n', exp: now + 300 },
        ['https://sso.example.com'],
        'vex-client',
        'n',
        now
      ).ok
    ).toBe(false);

    // Wrong nonce rejected
    expect(
      validateIdTokenClaims(
        { iss: 'https://sso.example.com', aud: 'vex-client', sub: 'u', nonce: 'wrong', exp: now + 300 },
        ['https://sso.example.com'],
        'vex-client',
        'expected',
        now
      ).ok
    ).toBe(false);

    // Admin API rejects non-HTTPS OIDC issuer
    const adminCookie = await loginAs('admin', 'AdminPassword123!');
    const badOidc = await app.inject({
      method: 'PUT',
      url: '/api/settings/oidc',
      cookies: { vex_session: adminCookie },
      payload: {
        enabled: true,
        issuerUrl: 'http://sso.example.com',
        clientId: 'vex',
      },
    });
    expect(badOidc.statusCode).toBe(400);
  });

  it('maintains backwards compatibility with legacy v1 encrypted secrets & recovery codes and handles wrong key cleanly', () => {
    // Simulate legacy v1 AES-GCM ciphertext (SHA-256 derived key, 3 colon-separated parts)
    const legacyKey = crypto.createHash('sha256').update(TEST_SECRET, 'utf8').digest();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', legacyKey, iv);
    const enc = Buffer.concat([cipher.update('legacy-secret-val', 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const legacyCiphertext = `${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;

    expect(decryptSecret(legacyCiphertext, TEST_SECRET)).toBe('legacy-secret-val');
    expect(() => decryptSecret(legacyCiphertext, 'completely-different-secret-key')).toThrow(
      SecretDecryptionError
    );

    // Legacy recovery code hash compatibility
    const legacyRecHash = crypto
      .createHmac('sha256', TEST_SECRET)
      .update('recovery:ABCD1234')
      .digest('hex');
    const check = verifyAndConsumeRecoveryCode('ABCD-1234', [legacyRecHash], TEST_SECRET);
    expect(check.matched).toBe(true);
    expect(check.remainingHashes).toHaveLength(0);
  });

  it('sets Content-Security-Policy header and rejects non-string user inputs with 400 instead of 500', async () => {
    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect(health.headers['content-security-policy']).toContain("default-src 'self'");
    expect(health.headers['content-security-policy']).toContain("frame-ancestors 'none'");

    const adminCookie = await loginAs('admin', 'AdminPassword123!');
    const badType = await app.inject({
      method: 'POST',
      url: '/api/users',
      cookies: { vex_session: adminCookie },
      payload: {
        username: 'validuser',
        displayName: 12345,
        password: 'ValidPassword123!',
        role: 'viewer',
      },
    });
    expect(badType.statusCode).toBe(400);
  });
});
