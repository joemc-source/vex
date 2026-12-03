import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../index.js';
import {
  clearTemperatureCache,
  compactTemperatureHistory,
  getTemperatureHistory,
  parsePatchedStatusThermal,
  parseSmartTemperature,
  parseSysfsThermalOutput,
  recordTemperatureSample,
  summarizeSensors,
} from '../services/temperature.js';

describe('Node Temperature Parsers', () => {
  it('parses Linux hwmon + thermal_zone sysfs output and deduplicates overlapping sensors', () => {
    const sampleStdout = [
      'HWMON|pch_skylake||58500||',
      'HWMON|coretemp|Package id 0|67000|80000|100000',
      'HWMON|coretemp|Core 0|64000|80000|100000',
      'HWMON|coretemp|Core 1|65000|80000|100000',
      'HWMON|iwlwifi_1||0||',
      'HWMON|broken||999000||',
      'THERMAL|pch_skylake|58000',
      'THERMAL|x86_pkg_temp|66000',
    ].join('\n');

    const sensors = parseSysfsThermalOutput(sampleStdout);
    expect(sensors).toHaveLength(4);
    expect(sensors.map((s) => s.label)).toEqual([
      'Chipset (pch_skylake)',
      'Package id 0',
      'Core 0',
      'Core 1',
    ]);

    const summary = summarizeSensors(sensors);
    expect(summary.cpuTemp).toBe(67);
    expect(summary.boardTemp).toBe(58.5);
    expect(summary.diskTemp).toBeNull();
    expect(summary.maxTemp).toBe(67);
  });

  it('falls back to thermal_zone CPU sensor when hwmon has no CPU entries', () => {
    const sampleStdout = ['THERMAL|cpu_thermal|52400', 'THERMAL|acpitz|41000'].join('\n');

    const sensors = parseSysfsThermalOutput(sampleStdout);
    expect(sensors).toHaveLength(2);
    const summary = summarizeSensors(sensors);
    expect(summary.cpuTemp).toBe(52.4);
    expect(summary.boardTemp).toBe(41);
  });

  it('parses AMD k10temp and NVMe hwmon readings', () => {
    const sampleStdout = [
      'HWMON|k10temp|Tctl|61250||',
      'HWMON|k10temp|Tccd1|58750||',
      'HWMON|nvme|Composite|43850|84850|89850',
    ].join('\n');

    const sensors = parseSysfsThermalOutput(sampleStdout);
    const summary = summarizeSensors(sensors);
    expect(summary.cpuTemp).toBe(61.3);
    expect(summary.diskTemp).toBe(43.9);
    expect(summary.maxTemp).toBe(61.3);
  });

  it('parses patched Proxmox /nodes/{node}/status thermalstate JSON', () => {
    const status = {
      cpu: 0.12,
      thermalstate: JSON.stringify({
        'coretemp-isa-0000': {
          Adapter: 'ISA adapter',
          'Package id 0': { temp1_input: 54.0, temp1_max: 80.0, temp1_crit: 100.0 },
          'Core 0': { temp2_input: 51.0 },
        },
        'nvme-pci-0100': {
          Adapter: 'PCI adapter',
          Composite: { temp1_input: 39.5 },
        },
      }),
    };

    const sensors = parsePatchedStatusThermal(status);
    expect(sensors).toHaveLength(3);
    expect(sensors.every((s) => s.source === 'api')).toBe(true);
    const summary = summarizeSensors(sensors);
    expect(summary.cpuTemp).toBe(54);
    expect(summary.diskTemp).toBe(39.5);
  });

  it('returns empty array for stock unpatched Proxmox status', () => {
    expect(parsePatchedStatusThermal({ cpu: 0.1, uptime: 12345 })).toEqual([]);
  });

  it('parses ATA/SATA and NVMe/SCSI SMART disk temperatures', () => {
    const sata = parseSmartTemperature(
      { devpath: '/dev/sda', model: 'KINGSTON_SUV400S37240G' },
      {
        type: 'ata',
        attributes: [
          { id: '194', name: 'Temperature_Celsius', raw: '50 (Min/Max 20/59)', value: 50 },
        ],
      }
    );
    expect(sata?.tempC).toBe(50);
    expect(sata?.category).toBe('disk');
    expect(sata?.source).toBe('smart');
    expect(sata?.label).toBe('/dev/sda (KINGSTON_SUV400S37240G)');

    const nvme = parseSmartTemperature(
      { devpath: '/dev/nvme0n1', model: 'Samsung 980 PRO' },
      {
        type: 'text',
        text: 'SMART/Health Information\nTemperature:                        42 Celsius\nAvailable Spare: 100%\n',
      }
    );
    expect(nvme?.tempC).toBe(42);

    const scsi = parseSmartTemperature(
      { devpath: '/dev/sdb' },
      {
        type: 'text',
        text: 'Current Drive Temperature:     37 C\nDrive Trip Temperature: 65 C\n',
      }
    );
    expect(scsi?.tempC).toBe(37);
  });
});

describe('Temperature History Persistence, Compaction & Cluster SSH API', () => {
  let tmpDir: string;
  let app: Awaited<ReturnType<typeof createApp>>['app'];
  let db: Awaited<ReturnType<typeof createApp>>['db'];

  beforeEach(async () => {
    clearTemperatureCache();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vex-temp-test-'));
    const created = await createApp({
      config: {
        dataDir: tmpDir,
        secretKey: 'test-secret-key-for-vex-temp-tests',
        cookieSecure: false,
        adminUsername: 'admin',
        adminPassword: 'AdminPassword123!',
      },
      dbFileName: ':memory:',
    });
    app = created.app;
    db = created.db;
  });

  afterEach(async () => {
    clearTemperatureCache();
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function loginAdmin(): Promise<string> {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'AdminPassword123!' },
    });
    return loginRes.cookies.find((c) => c.name === 'vex_session')!.value;
  }

  it('stores, throttles, queries by timeframe, and compacts temperature history', async () => {
    const cookie = await loginAdmin();
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/clusters',
      cookies: { vex_session: cookie },
      payload: {
        name: 'lab',
        host: '192.0.2.10',
        port: 8006,
        tokenId: 'root@pam!vex',
        tokenSecret: 'token-secret',
      },
    });
    const clusterId = createRes.json().cluster.id as string;

    const now = 1_750_000_000;
    // Record two samples 10s apart -> second should be throttled (minIntervalSec=30)
    expect(
      recordTemperatureSample(
        db.raw,
        clusterId,
        'pve01',
        { cpuTemp: 60, boardTemp: 48, diskTemp: 40, maxTemp: 60 },
        { nowSec: now - 120, minIntervalSec: 30 }
      )
    ).toBe(true);
    expect(
      recordTemperatureSample(
        db.raw,
        clusterId,
        'pve01',
        { cpuTemp: 61, boardTemp: 48, diskTemp: 40, maxTemp: 61 },
        { nowSec: now - 110, minIntervalSec: 30 }
      )
    ).toBe(false);

    // Record another sample 60s later
    expect(
      recordTemperatureSample(
        db.raw,
        clusterId,
        'pve01',
        { cpuTemp: 64, boardTemp: 50, diskTemp: 42, maxTemp: 64 },
        { nowSec: now - 60, minIntervalSec: 30 }
      )
    ).toBe(true);

    const hourHistory = getTemperatureHistory(db.raw, clusterId, 'pve01', 'hour', now);
    expect(hourHistory).toHaveLength(2);
    expect(hourHistory[0].cpuTemp).toBe(60);
    expect(hourHistory[1].cpuTemp).toBe(64);

    // Insert old samples (> 48h ago in same 15-min bucket) and expired sample (> 366d ago)
    const oldBucketBase = Math.floor((now - 3 * 86_400) / 900) * 900;
    recordTemperatureSample(
      db.raw,
      clusterId,
      'pve01',
      { cpuTemp: 50, boardTemp: 40, diskTemp: 35, maxTemp: 50 },
      { nowSec: oldBucketBase + 10, minIntervalSec: 0 }
    );
    recordTemperatureSample(
      db.raw,
      clusterId,
      'pve01',
      { cpuTemp: 56, boardTemp: 44, diskTemp: 37, maxTemp: 56 },
      { nowSec: oldBucketBase + 200, minIntervalSec: 0 }
    );
    recordTemperatureSample(
      db.raw,
      clusterId,
      'pve01',
      { cpuTemp: 99, boardTemp: 99, diskTemp: 99, maxTemp: 99 },
      { nowSec: now - 400 * 86_400, minIntervalSec: 0 }
    );

    compactTemperatureHistory(db.raw, now);

    // Expired sample removed, two old samples in same 15-min bucket compacted into 1 average (53C)
    const totalRows = (
      db.raw.prepare('SELECT COUNT(*) AS count FROM node_temperature_samples').get() as {
        count: number;
      }
    ).count;
    expect(totalRows).toBe(3);

    const weekHistory = getTemperatureHistory(db.raw, clusterId, 'pve01', 'week', now);
    expect(weekHistory[0].cpuTemp).toBe(53);
  });

  it('encrypts cluster SSH private keys at rest without leaking them and supports clearing', async () => {
    const cookie = await loginAdmin();
    const fakeKey = '-----BEGIN OPENSSH PRIVATE KEY-----\nSUPER_SECRET_SSH_KEY_MATERIAL\n-----END OPENSSH PRIVATE KEY-----';

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/clusters',
      cookies: { vex_session: cookie },
      payload: {
        name: 'lab-ssh',
        host: '192.0.2.20',
        port: 8006,
        tokenId: 'root@pam!vex',
        tokenSecret: 'token-secret',
        sshUsername: 'sensorbot',
        sshPort: 2222,
        sshPrivateKey: fakeKey,
      },
    });

    expect(createRes.statusCode).toBe(201);
    const body = createRes.json();
    expect(JSON.stringify(body)).not.toContain('SUPER_SECRET_SSH_KEY_MATERIAL');
    expect(body.cluster.sshUsername).toBe('sensorbot');
    expect(body.cluster.sshPort).toBe(2222);
    expect(body.cluster.hasSshKey).toBe(true);

    // Reject invalid SSH username / port
    const badPatch = await app.inject({
      method: 'PATCH',
      url: `/api/clusters/${body.cluster.id}`,
      cookies: { vex_session: cookie },
      payload: { sshUsername: 'bad user; rm -rf /' },
    });
    expect(badPatch.statusCode).toBe(400);

    // Clear SSH key
    const clearPatch = await app.inject({
      method: 'PATCH',
      url: `/api/clusters/${body.cluster.id}`,
      cookies: { vex_session: cookie },
      payload: { clearSshKey: true },
    });
    expect(clearPatch.statusCode).toBe(200);
    expect(clearPatch.json().cluster.hasSshKey).toBe(false);
    expect(clearPatch.json().cluster.sshUsername).toBeNull();
  });

  it('protects temperature endpoint with auth and validates node names', async () => {
    const unauth = await app.inject({
      method: 'GET',
      url: '/api/pve/default/nodes/pve01/temperatures',
    });
    expect(unauth.statusCode).toBe(401);

    const cookie = await loginAdmin();
    await app.inject({
      method: 'POST',
      url: '/api/clusters',
      cookies: { vex_session: cookie },
      payload: {
        name: 'lab',
        host: '192.0.2.10',
        port: 8006,
        tokenId: 'root@pam!vex',
        tokenSecret: 'token-secret',
      },
    });

    const badNode = await app.inject({
      method: 'GET',
      url: '/api/pve/default/nodes/..%2F..%2Fetc/temperatures',
      cookies: { vex_session: cookie },
    });
    expect(badNode.statusCode).toBe(400);
  });
});
