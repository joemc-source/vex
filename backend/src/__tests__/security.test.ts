import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import https from 'node:https';
import type { ClientRequest, IncomingMessage } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { FastifyRequest } from 'fastify';
import { createApp } from '../index.js';
import { sanitizePvePath, sanitizeUploadFilename } from '../services/proxmox.js';
import { isValidClusterHost, isValidTokenId } from '../routes/clusters.js';
import { isSameOriginWsRequest } from '../routes/console.js';
import { canAccessPveRoute } from '../routes/proxmox.js';

describe('Security & Input Hardening', () => {
  let tmpDir: string;
  let app: Awaited<ReturnType<typeof createApp>>['app'];
  let adminCookie: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vex-sec-test-'));
    const created = await createApp({
      config: {
        dataDir: tmpDir,
        secretKey: 'test-secret-key-for-vex-security-tests',
        cookieSecure: false,
        adminUsername: 'admin',
        adminPassword: 'AdminPassword123!',
      },
      dbFileName: ':memory:',
    });
    app = created.app;

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'AdminPassword123!' },
    });
    adminCookie = loginRes.cookies.find((c) => c.name === 'vex_session')!.value;

    await app.inject({
      method: 'POST',
      url: '/api/clusters',
      cookies: { vex_session: adminCookie },
      payload: {
        name: 'pve01',
        host: '192.0.2.10',
        port: 8006,
        tokenId: 'root@pam!vex',
        tokenSecret: 'secret-token',
      },
    });
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects path traversal and malformed Proxmox API paths', () => {
    expect(sanitizePvePath('/cluster/resources')).toBe('/cluster/resources');
    expect(sanitizePvePath('/nodes/pve01/storage/local/content/local%3Aiso%2Fubuntu.iso')).toBe(
      '/nodes/pve01/storage/local/content/local%3Aiso%2Fubuntu.iso'
    );

    expect(sanitizePvePath('/nodes/pve01/../access/users')).toBeNull();
    expect(sanitizePvePath('/nodes/pve01/%2e%2e/access/users')).toBeNull();
    expect(sanitizePvePath('/nodes/pve01/%25252e%25252e/access/users')).toBeNull();
    expect(sanitizePvePath('/nodes/pve01/%25252525252e%25252525252e/access/users')).toBeNull();
    expect(sanitizePvePath('/nodes/pve01/%252525252561/status')).toBeNull();
    expect(sanitizePvePath('/nodes/pve01/qemu/100/status/start/%2e%2e%2f%2e%2e')).toBeNull();
    expect(sanitizePvePath('/nodes//pve01')).toBeNull();
    expect(sanitizePvePath('/nodes/pve01?foo=bar')).toBeNull();
    expect(sanitizePvePath('/nodes/pve01#frag')).toBeNull();
    expect(sanitizePvePath('/nodes/pve01\\evil')).toBeNull();
    expect(sanitizePvePath('/nodes/pve01\x00')).toBeNull();

    expect(canAccessPveRoute('operator', 'POST', '/nodes/pve01/qemu/100/status/start/../../../access/users')).toBe(false);
    expect(canAccessPveRoute('admin', 'GET', '/nodes/pve01/%2e%2e/access/users')).toBe(false);
  });

  it('rejects traversal and malformed paths with HTTP 400 on /api/pve proxy', async () => {
    for (const badUrl of [
      '/api/pve/default/nodes/pve01/..%2faccess/users',
      '/api/pve/default/nodes/pve01/%252e%252e/access/users',
      '/api/pve/default/nodes/pve01/%25252e%25252e/access/users',
      '/api/pve/%64efault/nodes/pve01/..%2faccess',
      '/api/pve/%64efault/nodes//pve01',
      '/api/pve/default/nodes//pve01',
    ]) {
      const res = await app.inject({
        method: 'GET',
        url: badUrl,
        cookies: { vex_session: adminCookie },
      });
      expect(res.statusCode).toBe(400);
    }
  });

  it('rejects non-positive vmid (including 0) on /console/vnc and /console/term', async () => {
    for (const badPayload of [
      { node: 'pve01', type: 'qemu', vmid: 0 },
      { node: 'pve01', type: 'lxc', vmid: -1 },
      { node: 'pve01', type: 'qemu', vmid: null },
      { node: 'pve01', type: 'qemu', vmid: '' },
    ]) {
      const vncRes = await app.inject({
        method: 'POST',
        url: '/api/pve/default/console/vnc',
        cookies: { vex_session: adminCookie },
        payload: badPayload,
      });
      expect(vncRes.statusCode).toBe(400);

      const termRes = await app.inject({
        method: 'POST',
        url: '/api/pve/default/console/term',
        cookies: { vex_session: adminCookie },
        payload: badPayload,
      });
      expect(termRes.statusCode).toBe(400);
    }
  });

  it('validates WebSocket origin against first entry in comma-separated x-forwarded-host', () => {
    const makeReq = (headers: Record<string, string>) => ({ headers }) as unknown as FastifyRequest;

    expect(
      isSameOriginWsRequest(
        makeReq({
          origin: 'https://vex.example.internal',
          'x-forwarded-host': 'vex.example.internal, 10.0.0.1:3000',
          host: '127.0.0.1:3000',
        })
      )
    ).toBe(true);

    expect(
      isSameOriginWsRequest(
        makeReq({
          origin: 'https://evil.example',
          'x-forwarded-host': 'vex.example.internal, evil.example',
          host: '127.0.0.1:3000',
        })
      )
    ).toBe(false);
  });

  it('spools uploads to temp file, sends exact Content-Length without chunked encoding, and cleans up', async () => {
    let capturedHeaders: Record<string, string | number | string[] | undefined> = {};
    const receivedChunks: Buffer[] = [];

    const requestSpy = vi.spyOn(https, 'request').mockImplementation((options, callback) => {
      const opts = options as https.RequestOptions;
      capturedHeaders = (opts.headers ?? {}) as Record<string, string | number | string[] | undefined>;

      const fakeReq = new PassThrough() as unknown as ClientRequest;
      fakeReq.on('data', (chunk: Buffer) => receivedChunks.push(Buffer.from(chunk)));
      fakeReq.on('finish', () => {
        const fakeRes = new PassThrough() as unknown as IncomingMessage;
        fakeRes.statusCode = 200;
        fakeRes.statusMessage = 'OK';
        if (typeof callback === 'function') {
          callback(fakeRes);
        }
        fakeRes.end(JSON.stringify({ data: 'UPID:pve01:upload:ok' }));
      });
      return fakeReq;
    });

    try {
      const beforeTmpFiles = new Set(
        fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('vex-upload-'))
      );

      const boundary = '----TestBoundary12345';
      const filePayload = 'hello-proxmox-iso-payload-0123456789';
      const body = [
        `--${boundary}\r\n`,
        'Content-Disposition: form-data; name="content"\r\n\r\n',
        'iso\r\n',
        `--${boundary}\r\n`,
        'Content-Disposition: form-data; name="filename"; filename="test.iso"\r\n',
        'Content-Type: application/octet-stream\r\n\r\n',
        `${filePayload}\r\n`,
        `--${boundary}--\r\n`,
      ].join('');

      const res = await app.inject({
        method: 'POST',
        url: '/api/pve/default/upload/pve01/local',
        cookies: { vex_session: adminCookie },
        headers: {
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        payload: body,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ data: 'UPID:pve01:upload:ok' });

      const uploadedBody = Buffer.concat(receivedChunks);
      expect(capturedHeaders['Transfer-Encoding']).toBeUndefined();
      expect(capturedHeaders['transfer-encoding']).toBeUndefined();
      expect(Number(capturedHeaders['Content-Length'])).toBe(uploadedBody.length);
      expect(uploadedBody.toString('utf8')).toContain(filePayload);
      expect(uploadedBody.toString('utf8')).toContain('filename="test.iso"');

      const afterTmpFiles = fs
        .readdirSync(os.tmpdir())
        .filter((f) => f.startsWith('vex-upload-') && !beforeTmpFiles.has(f));
      expect(afterTmpFiles).toHaveLength(0);
    } finally {
      requestSpy.mockRestore();
    }
  });

  it('sanitizes multipart upload filenames against header injection and path separators', () => {
    expect(sanitizeUploadFilename('ubuntu-24.04.iso')).toBe('ubuntu-24.04.iso');
    expect(sanitizeUploadFilename('../../etc/passwd')).toBe('_.._etc_passwd');
    expect(sanitizeUploadFilename('evil"\r\nX-Injected: true.iso')).toBe('evil_X-Injected: true.iso');
    expect(sanitizeUploadFilename('...')).toBe('upload.bin');
  });

  it('validates cluster host, port, and tokenId on both POST and PATCH', async () => {
    expect(isValidClusterHost('192.0.2.10')).toBe(true);
    expect(isValidClusterHost('pve01.example.internal')).toBe(true);
    expect(isValidClusterHost('https://192.0.2.10')).toBe(false);
    expect(isValidClusterHost('192.0.2.10/evil')).toBe(false);

    expect(isValidTokenId('root@pam!vex')).toBe(true);
    expect(isValidTokenId('invalid-token')).toBe(false);

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/clusters',
      cookies: { vex_session: adminCookie },
    });
    const clusterId = listRes.json().clusters[0].id;

    const badPort = await app.inject({
      method: 'PATCH',
      url: `/api/clusters/${clusterId}`,
      cookies: { vex_session: adminCookie },
      payload: { port: 99999 },
    });
    expect(badPort.statusCode).toBe(400);

    const badHost = await app.inject({
      method: 'PATCH',
      url: `/api/clusters/${clusterId}`,
      cookies: { vex_session: adminCookie },
      payload: { host: 'https://192.0.2.10' },
    });
    expect(badHost.statusCode).toBe(400);
  });

  it('handles NaN and out-of-range pagination params safely on /api/audit', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/audit?limit=abc&offset=-50',
      cookies: { vex_session: adminCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.json().logs)).toBe(true);
  });

  it('sets defensive security headers on responses', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('same-origin');
  });
});
