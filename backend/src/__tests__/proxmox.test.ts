import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../index.js';
import { canAccessPveRoute } from '../routes/proxmox.js';
import { APP_VERSION } from '../version.js';

describe('Proxmox RBAC & Cluster API', () => {
  let tmpDir: string;
  let app: Awaited<ReturnType<typeof createApp>>['app'];

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vex-pve-test-'));
    const created = await createApp({
      config: {
        dataDir: tmpDir,
        secretKey: 'test-secret-key-for-vex-pve-tests',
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

  it('enforces RBAC rules for viewer, operator, and admin', () => {
    expect(canAccessPveRoute('viewer', 'GET', '/cluster/resources')).toBe(true);
    expect(canAccessPveRoute('viewer', 'POST', '/nodes/pve01/qemu/100/status/start')).toBe(false);

    expect(canAccessPveRoute('operator', 'POST', '/nodes/pve01/qemu/100/status/start')).toBe(true);
    expect(canAccessPveRoute('operator', 'POST', '/nodes/pve01/lxc/101/vncproxy')).toBe(true);
    expect(canAccessPveRoute('operator', 'DELETE', '/nodes/pve01/qemu/100')).toBe(false);
    expect(canAccessPveRoute('operator', 'POST', '/access/users')).toBe(false);

    expect(canAccessPveRoute('admin', 'DELETE', '/nodes/pve01/qemu/100')).toBe(true);
    expect(canAccessPveRoute('admin', 'POST', '/access/users')).toBe(true);
  });

  it('enforces admin-only firewall mutations across datacenter, node, qemu, and lxc scopes', () => {
    const scopes = [
      '/cluster/firewall',
      '/nodes/pve01/firewall',
      '/nodes/pve01/qemu/100/firewall',
      '/nodes/pve01/lxc/101/firewall',
    ];

    for (const base of scopes) {
      const optionsPath = `${base}/options`;
      const rulesPath = `${base}/rules`;
      const rulePosPath = `${base}/rules/0`;

      // Admin has full read/write/delete access to options and rules
      expect(canAccessPveRoute('admin', 'GET', optionsPath)).toBe(true);
      expect(canAccessPveRoute('admin', 'PUT', optionsPath)).toBe(true);
      expect(canAccessPveRoute('admin', 'GET', rulesPath)).toBe(true);
      expect(canAccessPveRoute('admin', 'POST', rulesPath)).toBe(true);
      expect(canAccessPveRoute('admin', 'GET', rulePosPath)).toBe(true);
      expect(canAccessPveRoute('admin', 'PUT', rulePosPath)).toBe(true);
      expect(canAccessPveRoute('admin', 'DELETE', rulePosPath)).toBe(true);

      // Operator and viewer can read firewall config but cannot mutate options or rules
      for (const role of ['operator', 'viewer'] as const) {
        expect(canAccessPveRoute(role, 'GET', optionsPath)).toBe(true);
        expect(canAccessPveRoute(role, 'GET', rulesPath)).toBe(true);
        expect(canAccessPveRoute(role, 'GET', rulePosPath)).toBe(true);

        expect(canAccessPveRoute(role, 'PUT', optionsPath)).toBe(false);
        expect(canAccessPveRoute(role, 'POST', optionsPath)).toBe(false);
        expect(canAccessPveRoute(role, 'DELETE', optionsPath)).toBe(false);
        expect(canAccessPveRoute(role, 'POST', rulesPath)).toBe(false);
        expect(canAccessPveRoute(role, 'PUT', rulePosPath)).toBe(false);
        expect(canAccessPveRoute(role, 'DELETE', rulePosPath)).toBe(false);
      }
    }
  });

  it('returns minimal health status, exposes version to authenticated users, and manages clusters without leaking token secrets', async () => {
    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json().status).toBe('ok');
    expect(health.json().version).toBeUndefined();
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+/);

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'AdminPassword123!' },
    });
    const cookie = loginRes.cookies.find((c) => c.name === 'vex_session')!.value;

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { vex_session: cookie },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().version).toBe(APP_VERSION);

    const createCluster = await app.inject({
      method: 'POST',
      url: '/api/clusters',
      cookies: { vex_session: cookie },
      payload: {
        name: 'pve01',
        host: '192.0.2.10',
        port: 8006,
        tokenId: 'root@pam!vex',
        tokenSecret: 'super-secret-token-value',
        verifySsl: false,
      },
    });
    expect(createCluster.statusCode).toBe(201);
    expect(JSON.stringify(createCluster.json())).not.toContain('super-secret-token-value');

    const listClusters = await app.inject({
      method: 'GET',
      url: '/api/clusters',
      cookies: { vex_session: cookie },
    });
    expect(listClusters.statusCode).toBe(200);
    expect(listClusters.json().clusters).toHaveLength(1);
    expect(JSON.stringify(listClusters.json())).not.toContain('super-secret-token-value');
  });

  it('blocks viewer from mutating Proxmox resources via proxy', async () => {
    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'AdminPassword123!' },
    });
    const adminCookie = adminLogin.cookies.find((c) => c.name === 'vex_session')!.value;

    await app.inject({
      method: 'POST',
      url: '/api/clusters',
      cookies: { vex_session: adminCookie },
      payload: {
        name: 'pve01',
        host: '192.0.2.10',
        port: 8006,
        tokenId: 'root@pam!vex',
        tokenSecret: 'secret',
      },
    });

    await app.inject({
      method: 'POST',
      url: '/api/users',
      cookies: { vex_session: adminCookie },
      payload: {
        username: 'readonly',
        password: 'ViewerPassword123!',
        role: 'viewer',
      },
    });

    const viewerLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'readonly', password: 'ViewerPassword123!' },
    });
    const viewerCookie = viewerLogin.cookies.find((c) => c.name === 'vex_session')!.value;

    const mutRes = await app.inject({
      method: 'POST',
      url: '/api/pve/default/nodes/pve01/qemu/100/status/start',
      cookies: { vex_session: viewerCookie },
      payload: {},
    });
    expect(mutRes.statusCode).toBe(403);
  });
});
