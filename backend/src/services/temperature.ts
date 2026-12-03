import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Client as SshClient, type ConnectConfig } from 'ssh2';
import type { AppConfig } from '../config.js';
import { decryptSecret } from '../db/crypto.js';
import {
  pruneAuditLogs,
  pruneExpiredSessions,
  type ClusterRow,
  type ClusterSshHostKeyRow,
  type UserRole,
} from '../db/index.js';
import { pveRequest } from './proxmox.js';

export type TemperatureSensorCategory = 'cpu' | 'board' | 'disk' | 'other';
export type TemperatureSource = 'api' | 'ssh' | 'smart';
export type TemperatureTimeframe = 'hour' | 'day' | 'week' | 'month' | 'year';

export interface TemperatureSensor {
  id: string;
  label: string;
  chip: string;
  category: TemperatureSensorCategory;
  tempC: number;
  highC?: number | null;
  critC?: number | null;
  source: TemperatureSource;
}

export interface NodeTemperatureSnapshot {
  node: string;
  cpuTemp: number | null;
  boardTemp: number | null;
  diskTemp: number | null;
  maxTemp: number | null;
  sensors: TemperatureSensor[];
  sources: TemperatureSource[];
  sshConfigured: boolean;
  sshAuthMode: 'key' | 'none';
  sshError?: string;
  updatedAt: number;
}

export interface TemperatureHistoryPoint {
  time: number;
  cpuTemp: number | null;
  boardTemp: number | null;
  diskTemp: number | null;
  maxTemp: number | null;
}

// Static, read-only POSIX shell snippet (no user input is ever interpolated).
const SYSFS_THERMAL_CMD = [
  'for d in /sys/class/hwmon/hwmon*; do',
  '  [ -d "$d" ] || continue;',
  '  chip=$(cat "$d/name" 2>/dev/null || basename "$d");',
  '  for f in "$d"/temp*_input; do',
  '    [ -r "$f" ] || continue;',
  '    val=$(cat "$f" 2>/dev/null);',
  '    [ -n "$val" ] || continue;',
  '    base=${f%_input};',
  '    lbl=$(cat "${base}_label" 2>/dev/null);',
  '    max=$(cat "${base}_max" 2>/dev/null);',
  '    crit=$(cat "${base}_crit" 2>/dev/null);',
  '    printf \'HWMON|%s|%s|%s|%s|%s\\n\' "$chip" "$lbl" "$val" "$max" "$crit";',
  '  done;',
  'done;',
  'for z in /sys/class/thermal/thermal_zone*; do',
  '  [ -d "$z" ] || continue;',
  '  zt=$(cat "$z/type" 2>/dev/null || basename "$z");',
  '  zv=$(cat "$z/temp" 2>/dev/null);',
  '  [ -n "$zv" ] || continue;',
  '  printf \'THERMAL|%s|%s\\n\' "$zt" "$zv";',
  'done',
].join(' ');

const SNAPSHOT_TTL_MS = 10_000;
const SMART_TTL_MS = 60_000;
const NODE_IP_TTL_MS = 5 * 60_000;
const SSH_READY_TIMEOUT_MS = 5_000;
const SSH_EXEC_TIMEOUT_MS = 7_000;

const snapshotCache = new Map<string, { expiresAt: number; data: NodeTemperatureSnapshot }>();
const smartCache = new Map<string, { expiresAt: number; sensors: TemperatureSensor[] }>();
const nodeIpCache = new Map<string, { expiresAt: number; map: Map<string, string> }>();
const inFlightCollections = new Map<string, Promise<NodeTemperatureSnapshot>>();

export function clearTemperatureCache(clusterId?: string): void {
  if (!clusterId) {
    snapshotCache.clear();
    smartCache.clear();
    nodeIpCache.clear();
    return;
  }
  const prefix = `${clusterId}:`;
  for (const key of snapshotCache.keys()) {
    if (key.startsWith(prefix)) snapshotCache.delete(key);
  }
  for (const key of smartCache.keys()) {
    if (key.startsWith(prefix)) smartCache.delete(key);
  }
  nodeIpCache.delete(clusterId);
}

function roundTemp(value: number): number {
  return Math.round(value * 10) / 10;
}

function isReasonableTempC(value: number): boolean {
  return Number.isFinite(value) && value > -40 && value <= 150 && value !== 0;
}

function parseMilliCelsius(raw?: string): number | null {
  if (!raw) return null;
  const num = Number(raw.trim());
  if (!Number.isFinite(num)) return null;
  // Linux hwmon/thermal sysfs reports millidegrees C, though a few drivers report degrees C
  const c = Math.abs(num) >= 1000 ? num / 1000 : num;
  return isReasonableTempC(c) ? roundTemp(c) : null;
}

export function classifySensor(chip: string, label: string): TemperatureSensorCategory {
  const c = chip.toLowerCase();
  const l = label.toLowerCase();

  if (
    /^(coretemp|k10temp|zenpower|zenpower3|cpu_thermal|cpu-thermal|soc_thermal|soc-thermal|x86_pkg_temp|fam15h_power)/.test(
      c
    )
  ) {
    return 'cpu';
  }
  if (/^(nvme|drivetemp)/.test(c)) {
    return 'disk';
  }
  if (/^(package|core\s*\d+|tctl|tdie|tccd\d*|cpu|cputin|peci|x86_pkg_temp)/.test(l)) {
    return 'cpu';
  }
  if (/^(composite|drive|disk|hdd|ssd|nvme)/.test(l)) {
    return 'disk';
  }
  if (
    /^(pch_|acpitz|acpi|nct\d|it87|w83|lm\d|asus|gigabyte|msi|amdgpu|nouveau|iwlwifi|spd\d|jc42|thinkpad|dell_smm|int340|sen\d)/.test(
      c
    ) ||
    /^(systin|auxtin|motherboard|board|chipset|pch|ambient|vrm|mos|dimm|ram|gpu|edge|junction|wifi|temp\d)/.test(
      l
    )
  ) {
    return 'board';
  }
  return 'other';
}

function formatChipDisplayName(chip: string): string {
  const lower = chip.toLowerCase();
  if (lower.startsWith('pch_')) return `Chipset (${chip})`;
  if (lower === 'x86_pkg_temp') return 'CPU Package';
  if (lower === 'cpu_thermal' || lower === 'cpu-thermal') return 'CPU';
  if (lower === 'acpitz') return 'ACPI Thermal Zone';
  if (lower.startsWith('iwlwifi')) return 'Wi-Fi';
  return chip;
}

export function parseSysfsThermalOutput(stdout: string): TemperatureSensor[] {
  const hwmonSensors: TemperatureSensor[] = [];
  const thermalZones: Array<{ type: string; tempC: number }> = [];
  const hwmonChips = new Set<string>();
  let idx = 0;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split('|');

    if (parts[0] === 'HWMON' && parts.length >= 4) {
      const chip = (parts[1] || 'hwmon').trim();
      const rawLabel = (parts[2] || '').trim();
      const tempC = parseMilliCelsius(parts[3]);
      if (tempC === null) continue;
      const highC = parseMilliCelsius(parts[4]);
      const critC = parseMilliCelsius(parts[5]);
      const label = rawLabel || formatChipDisplayName(chip);
      const category = classifySensor(chip, rawLabel || chip);
      hwmonChips.add(chip.toLowerCase());
      hwmonSensors.push({
        id: `ssh:${chip}:${label}:${++idx}`,
        label,
        chip,
        category,
        tempC,
        highC,
        critC,
        source: 'ssh',
      });
    } else if (parts[0] === 'THERMAL' && parts.length >= 3) {
      const type = (parts[1] || 'thermal').trim();
      const tempC = parseMilliCelsius(parts[2]);
      if (tempC === null) continue;
      thermalZones.push({ type, tempC });
    }
  }

  const hasHwmonCpu = hwmonSensors.some((s) => s.category === 'cpu');
  const results = [...hwmonSensors];

  for (const tz of thermalZones) {
    const lowerType = tz.type.toLowerCase();
    // Avoid duplicating sensors already exposed cleanly via hwmon
    if (hwmonChips.has(lowerType)) continue;
    if (lowerType === 'x86_pkg_temp' && hasHwmonCpu) continue;

    const category = classifySensor(tz.type, tz.type);
    results.push({
      id: `ssh:thermal:${tz.type}:${++idx}`,
      label: formatChipDisplayName(tz.type),
      chip: tz.type,
      category,
      tempC: tz.tempC,
      source: 'ssh',
    });
  }

  return results;
}

export function parsePatchedStatusThermal(
  status: Record<string, unknown> | null | undefined
): TemperatureSensor[] {
  if (!status || typeof status !== 'object') return [];
  const raw = status.thermalstate ?? status.sensors;
  if (!raw) return [];

  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  const sensors: TemperatureSensor[] = [];
  let idx = 0;

  for (const [chipKey, chipVal] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof chipVal === 'number' && isReasonableTempC(chipVal)) {
      sensors.push({
        id: `api:${chipKey}:${++idx}`,
        label: formatChipDisplayName(chipKey),
        chip: chipKey,
        category: classifySensor(chipKey, chipKey),
        tempC: roundTemp(chipVal),
        source: 'api',
      });
      continue;
    }

    if (!chipVal || typeof chipVal !== 'object' || Array.isArray(chipVal)) continue;

    for (const [featKey, featVal] of Object.entries(chipVal as Record<string, unknown>)) {
      if (featKey === 'Adapter' || !featVal || typeof featVal !== 'object' || Array.isArray(featVal)) {
        continue;
      }
      const metrics = featVal as Record<string, unknown>;
      let inputTemp: number | null = null;
      let highC: number | null = null;
      let critC: number | null = null;

      for (const [mKey, mVal] of Object.entries(metrics)) {
        const num = Number(mVal);
        if (!Number.isFinite(num)) continue;
        if (/^temp\d+_input$/i.test(mKey) && isReasonableTempC(num)) {
          inputTemp = roundTemp(num);
        } else if (/^temp\d+_max$/i.test(mKey) && isReasonableTempC(num)) {
          highC = roundTemp(num);
        } else if (/^temp\d+_crit$/i.test(mKey) && isReasonableTempC(num)) {
          critC = roundTemp(num);
        }
      }

      if (inputTemp !== null) {
        sensors.push({
          id: `api:${chipKey}:${featKey}:${++idx}`,
          label: featKey,
          chip: chipKey,
          category: classifySensor(chipKey, featKey),
          tempC: inputTemp,
          highC,
          critC,
          source: 'api',
        });
      }
    }
  }

  return sensors;
}

export function parseSmartTemperature(
  disk: { devpath?: string; model?: string; type?: string },
  smartData: Record<string, unknown> | null | undefined
): TemperatureSensor | null {
  if (!smartData || typeof smartData !== 'object') return null;

  const devpath = String(disk.devpath || 'disk').trim();
  const model = String(disk.model || '').trim();
  const label = model ? `${devpath} (${model})` : devpath;
  let tempC: number | null = null;

  // 1. SATA / ATA SMART attributes table
  if (Array.isArray(smartData.attributes)) {
    const attrs = smartData.attributes as Array<Record<string, unknown>>;
    const preferred =
      attrs.find((a) => /^temperature_celsius$/i.test(String(a.name || '').trim())) ??
      attrs.find((a) =>
        /^(airflow_temperature_cel|temperature_internal|drive_temperature)$/i.test(
          String(a.name || '').trim()
        )
      ) ??
      attrs.find((a) => {
        const id = String(a.id || '').trim();
        return id === '194' || id === '190';
      });

    if (preferred) {
      const rawStr = String(preferred.raw ?? '').trim();
      const rawMatch = /^(-?\d+(?:\.\d+)?)/.exec(rawStr);
      if (rawMatch) {
        const val = Number(rawMatch[1]);
        if (val > 0 && val <= 130) {
          tempC = roundTemp(val);
        }
      }
      if (tempC === null && preferred.value !== undefined) {
        const val = Number(preferred.value);
        if (val > 0 && val <= 130) {
          tempC = roundTemp(val);
        }
      }
    }
  }

  // 2. NVMe / SCSI SMART text output
  if (tempC === null && typeof smartData.text === 'string') {
    const text = smartData.text;
    const patterns = [
      /(?:^|\n)\s*(?:Composite\s+)?Temperature:\s*(-?\d+(?:\.\d+)?)\s*(?:Celsius|°C|C\b)/i,
      /(?:^|\n)\s*Current Drive Temperature:\s*(-?\d+(?:\.\d+)?)\s*(?:Celsius|°C|C\b)/i,
      /(?:^|\n)\s*Temperature Sensor 1:\s*(-?\d+(?:\.\d+)?)\s*(?:Celsius|°C|C\b)/i,
    ];
    for (const re of patterns) {
      const match = re.exec(text);
      if (match) {
        const val = Number(match[1]);
        if (val > 0 && val <= 130) {
          tempC = roundTemp(val);
          break;
        }
      }
    }
  }

  if (tempC === null) return null;

  return {
    id: `smart:${devpath}`,
    label,
    chip: 'smart',
    category: 'disk',
    tempC,
    source: 'smart',
  };
}

export function summarizeSensors(sensors: TemperatureSensor[]): {
  cpuTemp: number | null;
  boardTemp: number | null;
  diskTemp: number | null;
  maxTemp: number | null;
} {
  if (sensors.length === 0) {
    return { cpuTemp: null, boardTemp: null, diskTemp: null, maxTemp: null };
  }

  const cpuSensors = sensors.filter((s) => s.category === 'cpu');
  const boardSensors = sensors.filter((s) => s.category === 'board');
  const diskSensors = sensors.filter((s) => s.category === 'disk');

  // Prefer CPU package/die sensor over individual cores for the headline CPU temp
  const primaryCpu =
    cpuSensors.find((s) => /^(package|tctl|tdie|cpu package|cpu$)/i.test(s.label)) ??
    cpuSensors.reduce<TemperatureSensor | null>(
      (best, cur) => (!best || cur.tempC > best.tempC ? cur : best),
      null
    );

  const cpuTemp = primaryCpu ? primaryCpu.tempC : null;
  const boardTemp =
    boardSensors.length > 0 ? Math.max(...boardSensors.map((s) => s.tempC)) : null;
  const diskTemp = diskSensors.length > 0 ? Math.max(...diskSensors.map((s) => s.tempC)) : null;
  const maxTemp = Math.max(...sensors.map((s) => s.tempC));

  return { cpuTemp, boardTemp, diskTemp, maxTemp };
}

export function computeSshHostKeyInfo(rawKey: Buffer): { fingerprint: string; keyType: string } {
  const hashB64 = crypto.createHash('sha256').update(rawKey).digest('base64').replace(/=+$/, '');
  let keyType = '';
  if (rawKey.length >= 4) {
    const typeLen = rawKey.readUInt32BE(0);
    if (typeLen > 0 && typeLen <= 64 && rawKey.length >= 4 + typeLen) {
      const candidate = rawKey.subarray(4, 4 + typeLen).toString('ascii');
      if (/^[a-z0-9@._-]+$/i.test(candidate)) {
        keyType = candidate;
      }
    }
  }
  return { fingerprint: `SHA256:${hashB64}`, keyType };
}

export function verifyOrPinSshHostKey(
  db: DatabaseSync,
  clusterId: string,
  host: string,
  port: number,
  rawKey: Buffer
): { ok: true; fingerprint: string; keyType: string; newlyPinned: boolean } | { ok: false; error: string; fingerprint: string } {
  const { fingerprint, keyType } = computeSshHostKeyInfo(rawKey);
  const nowIso = new Date().toISOString();

  const existing = db
    .prepare(
      'SELECT cluster_id, host, port, fingerprint, key_type, first_seen_at, last_seen_at FROM cluster_ssh_host_keys WHERE cluster_id = ? AND host = ? AND port = ?'
    )
    .get(clusterId, host, port) as ClusterSshHostKeyRow | undefined;

  if (!existing) {
    db.prepare(
      `INSERT INTO cluster_ssh_host_keys (cluster_id, host, port, fingerprint, key_type, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(clusterId, host, port, fingerprint, keyType, nowIso, nowIso);
    return { ok: true, fingerprint, keyType, newlyPinned: true };
  }

  const expectedBuf = Buffer.from(existing.fingerprint, 'utf8');
  const actualBuf = Buffer.from(fingerprint, 'utf8');
  if (
    expectedBuf.length !== actualBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, actualBuf)
  ) {
    return {
      ok: false,
      fingerprint,
      error: `SSH host key mismatch for ${host}:${port} (expected ${existing.fingerprint}, received ${fingerprint}). If the host was rebuilt, reset pinned SSH host keys in Settings.`,
    };
  }

  db.prepare(
    'UPDATE cluster_ssh_host_keys SET last_seen_at = ? WHERE cluster_id = ? AND host = ? AND port = ?'
  ).run(nowIso, clusterId, host, port);

  return { ok: true, fingerprint, keyType, newlyPinned: false };
}

export function listClusterSshHostKeys(
  db: DatabaseSync,
  clusterId: string
): Array<{
  host: string;
  port: number;
  fingerprint: string;
  keyType: string;
  firstSeenAt: string;
  lastSeenAt: string;
}> {
  const rows = db
    .prepare(
      'SELECT host, port, fingerprint, key_type, first_seen_at, last_seen_at FROM cluster_ssh_host_keys WHERE cluster_id = ? ORDER BY host ASC, port ASC'
    )
    .all(clusterId) as unknown as ClusterSshHostKeyRow[];
  return rows.map((r) => ({
    host: r.host,
    port: r.port,
    fingerprint: r.fingerprint,
    keyType: r.key_type,
    firstSeenAt: r.first_seen_at,
    lastSeenAt: r.last_seen_at,
  }));
}

export function clearClusterSshHostKeys(db: DatabaseSync, clusterId: string): number {
  const res = db
    .prepare('DELETE FROM cluster_ssh_host_keys WHERE cluster_id = ?')
    .run(clusterId);
  return Number(res.changes ?? 0);
}

export function resolveSshCredentials(
  cluster: ClusterRow,
  secretKey: string
): {
  mode: 'key' | 'none';
  username?: string;
  port: number;
  privateKey?: string;
} {
  const port = cluster.ssh_port || 22;

  if (cluster.ssh_private_key_enc) {
    return {
      mode: 'key',
      username: cluster.ssh_username?.trim() || 'vex-sensors',
      port,
      privateKey: decryptSecret(cluster.ssh_private_key_enc, secretKey),
    };
  }

  // Never fall back to root@pam password authentication over SSH.
  return { mode: 'none', port };
}

async function resolveNodeHost(
  cluster: ClusterRow,
  secretKey: string,
  node: string,
  tokenRole: UserRole = 'admin'
): Promise<string> {
  const cached = nodeIpCache.get(cluster.id);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.map.get(node) ?? cluster.host;
  }

  try {
    const statusList = await pveRequest<Array<{ type?: string; name?: string; ip?: string }>>(
      cluster,
      secretKey,
      'GET',
      '/cluster/status',
      { timeoutMs: 5_000, tokenRole }
    );
    const map = new Map<string, string>();
    if (Array.isArray(statusList)) {
      for (const item of statusList) {
        if (item?.type === 'node' && item.name && item.ip) {
          map.set(item.name, item.ip);
        }
      }
    }
    nodeIpCache.set(cluster.id, { expiresAt: Date.now() + NODE_IP_TTL_MS, map });
    return map.get(node) ?? cluster.host;
  } catch {
    return cluster.host;
  }
}

function runSshCommand(
  db: DatabaseSync,
  clusterId: string,
  host: string,
  creds: { username: string; port: number; privateKey: string },
  command: string
): Promise<{ stdout: string; hostKeyFingerprint?: string }> {
  return new Promise((resolve, reject) => {
    const conn = new SshClient();
    let settled = false;
    let stdout = '';
    let stderr = '';
    let hostKeyError: string | null = null;
    let hostKeyFingerprint: string | undefined;

    const finish = (err: Error | null, result?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        conn.end();
        conn.destroy();
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve({ stdout: result ?? '', hostKeyFingerprint });
    };

    const timer = setTimeout(() => {
      finish(new Error('SSH sensor read timed out'));
    }, SSH_EXEC_TIMEOUT_MS);

    conn.on('ready', () => {
      conn.exec(command, (err, stream) => {
        if (err) {
          finish(err);
          return;
        }
        stream.on('data', (chunk: Buffer) => {
          stdout += chunk.toString('utf8');
        });
        stream.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8');
        });
        stream.on('close', () => {
          finish(null, stdout);
        });
        stream.on('error', (streamErr: Error) => {
          finish(streamErr);
        });
      });
    });

    conn.on('error', (err) => {
      finish(new Error(hostKeyError || err.message || stderr || 'SSH connection failed'));
    });

    const connectCfg: ConnectConfig = {
      host,
      port: creds.port,
      username: creds.username,
      privateKey: creds.privateKey,
      readyTimeout: SSH_READY_TIMEOUT_MS,
      tryKeyboard: false,
      hostVerifier: (rawKey: Buffer) => {
        const check = verifyOrPinSshHostKey(db, clusterId, host, creds.port, rawKey);
        if (!check.ok) {
          hostKeyError = check.error;
          return false;
        }
        hostKeyFingerprint = check.fingerprint;
        return true;
      },
    };

    try {
      conn.connect(connectCfg);
    } catch (err) {
      finish(err instanceof Error ? err : new Error('Invalid SSH configuration'));
    }
  });
}

export async function testClusterSsh(
  db: DatabaseSync,
  cluster: ClusterRow,
  secretKey: string
): Promise<{
  configured: boolean;
  mode: 'key' | 'none';
  ok?: boolean;
  sensorCount?: number;
  hostKeyFingerprint?: string;
  error?: string;
}> {
  let creds: ReturnType<typeof resolveSshCredentials>;
  try {
    creds = resolveSshCredentials(cluster, secretKey);
  } catch (err) {
    return {
      configured: Boolean(cluster.ssh_private_key_enc),
      mode: 'key',
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to decrypt SSH private key',
    };
  }
  if (creds.mode === 'none' || !creds.username || !creds.privateKey) {
    return { configured: false, mode: 'none' };
  }
  try {
    const res = await runSshCommand(
      db,
      cluster.id,
      cluster.host,
      {
        username: creds.username,
        port: creds.port,
        privateKey: creds.privateKey,
      },
      SYSFS_THERMAL_CMD
    );
    const parsed = parseSysfsThermalOutput(res.stdout);
    return {
      configured: true,
      mode: 'key',
      ok: true,
      sensorCount: parsed.length,
      hostKeyFingerprint: res.hostKeyFingerprint,
    };
  } catch (err) {
    return {
      configured: true,
      mode: 'key',
      ok: false,
      error: err instanceof Error ? err.message : 'SSH connection failed',
    };
  }
}

async function fetchSmartDiskSensors(
  cluster: ClusterRow,
  secretKey: string,
  node: string,
  tokenRole: UserRole
): Promise<TemperatureSensor[]> {
  const cacheKey = `${cluster.id}:${node}`;
  const cached = smartCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.sensors;
  }

  try {
    const disks = await pveRequest<Array<{ devpath?: string; model?: string; type?: string }>>(
      cluster,
      secretKey,
      'GET',
      `/nodes/${encodeURIComponent(node)}/disks/list`,
      { timeoutMs: 8_000, tokenRole }
    );
    if (!Array.isArray(disks) || disks.length === 0) {
      smartCache.set(cacheKey, { expiresAt: Date.now() + SMART_TTL_MS, sensors: [] });
      return [];
    }

    const targets = disks.filter((d) => typeof d?.devpath === 'string' && d.devpath.startsWith('/dev/')).slice(0, 12);
    const settled = await Promise.allSettled(
      targets.map(async (disk) => {
        const smart = await pveRequest<Record<string, unknown>>(
          cluster,
          secretKey,
          'GET',
          `/nodes/${encodeURIComponent(node)}/disks/smart`,
          { query: { disk: disk.devpath }, timeoutMs: 8_000, tokenRole }
        );
        return parseSmartTemperature(disk, smart);
      })
    );

    const sensors: TemperatureSensor[] = [];
    for (const res of settled) {
      if (res.status === 'fulfilled' && res.value) {
        sensors.push(res.value);
      }
    }

    smartCache.set(cacheKey, { expiresAt: Date.now() + SMART_TTL_MS, sensors });
    return sensors;
  } catch {
    return [];
  }
}

export async function collectNodeTemperatures(
  db: DatabaseSync,
  cluster: ClusterRow,
  secretKey: string,
  node: string,
  options: { useReadOnly?: boolean; tokenRole?: UserRole; bypassCache?: boolean } = {}
): Promise<NodeTemperatureSnapshot> {
  const cacheKey = `${cluster.id}:${node}`;
  if (!options.bypassCache) {
    const cached = snapshotCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
  }

  const existingFlight = inFlightCollections.get(cacheKey);
  if (existingFlight) {
    return existingFlight;
  }

  const task = (async (): Promise<NodeTemperatureSnapshot> => {
    const tokenRole: UserRole =
      options.tokenRole ?? (options.useReadOnly ? 'viewer' : 'admin');
    const sensors: TemperatureSensor[] = [];
    const sources = new Set<TemperatureSource>();
    let sshCreds: ReturnType<typeof resolveSshCredentials> = { mode: 'none', port: cluster.ssh_port || 22 };
    let sshError: string | undefined;
    try {
      sshCreds = resolveSshCredentials(cluster, secretKey);
    } catch (err) {
      sshError = err instanceof Error ? err.message : 'Failed to decrypt SSH private key';
    }
    const sshConfigured = sshCreds.mode !== 'none' || Boolean(cluster.ssh_private_key_enc);

    // 1. Check patched Proxmox API status (`thermalstate` / `sensors`) + SMART disks in parallel
    const [statusResult, smartResult] = await Promise.allSettled([
      pveRequest<Record<string, unknown>>(
        cluster,
        secretKey,
        'GET',
        `/nodes/${encodeURIComponent(node)}/status`,
        { timeoutMs: 8_000, tokenRole }
      ),
      fetchSmartDiskSensors(cluster, secretKey, node, tokenRole),
    ]);

    if (statusResult.status === 'fulfilled') {
      const apiSensors = parsePatchedStatusThermal(statusResult.value);
      if (apiSensors.length > 0) {
        sensors.push(...apiSensors);
        sources.add('api');
      }
    }

    // 2. If patched API didn't supply CPU/board sensors, read Linux sysfs via key-only SSH
    const hasCpuFromApi = sensors.some((s) => s.category === 'cpu');
    if (!hasCpuFromApi && sshCreds.mode === 'key' && sshCreds.username && sshCreds.privateKey) {
      try {
        const sshHost = await resolveNodeHost(cluster, secretKey, node, tokenRole);
        const res = await runSshCommand(
          db,
          cluster.id,
          sshHost,
          {
            username: sshCreds.username,
            port: sshCreds.port,
            privateKey: sshCreds.privateKey,
          },
          SYSFS_THERMAL_CMD
        );
        const sshSensors = parseSysfsThermalOutput(res.stdout);
        if (sshSensors.length > 0) {
          sensors.push(...sshSensors);
          sources.add('ssh');
        }
      } catch (err) {
        sshError = err instanceof Error ? err.message : 'SSH sensor read failed';
      }
    }

    // 3. Merge SMART disk temperatures (avoiding duplicate generic nvme hwmon entries if SMART covers NVMe)
    if (smartResult.status === 'fulfilled' && smartResult.value.length > 0) {
      const hasNvmeSmart = smartResult.value.some((s) => /nvme/i.test(s.label));
      if (hasNvmeSmart) {
        for (let i = sensors.length - 1; i >= 0; i--) {
          if (sensors[i].source === 'ssh' && sensors[i].category === 'disk' && /^nvme/i.test(sensors[i].chip)) {
            sensors.splice(i, 1);
          }
        }
      }
      sensors.push(...smartResult.value);
      sources.add('smart');
    }

    const summary = summarizeSensors(sensors);
    const snapshot: NodeTemperatureSnapshot = {
      node,
      cpuTemp: summary.cpuTemp,
      boardTemp: summary.boardTemp,
      diskTemp: summary.diskTemp,
      maxTemp: summary.maxTemp,
      sensors,
      sources: Array.from(sources),
      sshConfigured,
      sshAuthMode: sshCreds.mode,
      ...(sshError ? { sshError } : {}),
      updatedAt: Date.now(),
    };

    snapshotCache.set(cacheKey, { expiresAt: Date.now() + SNAPSHOT_TTL_MS, data: snapshot });
    recordTemperatureSample(db, cluster.id, node, snapshot);
    return snapshot;
  })();

  inFlightCollections.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightCollections.delete(cacheKey);
  }
}

export function recordTemperatureSample(
  db: DatabaseSync,
  clusterId: string,
  node: string,
  snapshot: Pick<NodeTemperatureSnapshot, 'cpuTemp' | 'boardTemp' | 'diskTemp' | 'maxTemp'>,
  options: { nowSec?: number; minIntervalSec?: number } = {}
): boolean {
  if (
    snapshot.cpuTemp === null &&
    snapshot.boardTemp === null &&
    snapshot.diskTemp === null &&
    snapshot.maxTemp === null
  ) {
    return false;
  }

  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const minIntervalSec = options.minIntervalSec ?? 30;

  if (minIntervalSec > 0) {
    const last = db
      .prepare(
        `SELECT recorded_at FROM node_temperature_samples
         WHERE cluster_id = ? AND node = ?
         ORDER BY recorded_at DESC LIMIT 1`
      )
      .get(clusterId, node) as { recorded_at: number } | undefined;

    if (last && nowSec - last.recorded_at < minIntervalSec) {
      return false;
    }
  }

  db.prepare(
    `INSERT INTO node_temperature_samples (cluster_id, node, recorded_at, cpu_temp, board_temp, disk_temp, max_temp)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    clusterId,
    node,
    nowSec,
    snapshot.cpuTemp,
    snapshot.boardTemp,
    snapshot.diskTemp,
    snapshot.maxTemp
  );
  return true;
}

const TIMEFRAME_WINDOWS: Record<TemperatureTimeframe, { windowSec: number; bucketSec: number }> = {
  hour: { windowSec: 3600, bucketSec: 60 },
  day: { windowSec: 86_400, bucketSec: 300 },
  week: { windowSec: 7 * 86_400, bucketSec: 1800 },
  month: { windowSec: 30 * 86_400, bucketSec: 7200 },
  year: { windowSec: 365 * 86_400, bucketSec: 86_400 },
};

export function isValidTemperatureTimeframe(val: unknown): val is TemperatureTimeframe {
  return typeof val === 'string' && val in TIMEFRAME_WINDOWS;
}

export function getTemperatureHistory(
  db: DatabaseSync,
  clusterId: string,
  node: string,
  timeframe: TemperatureTimeframe = 'hour',
  nowSec = Math.floor(Date.now() / 1000)
): TemperatureHistoryPoint[] {
  const { windowSec, bucketSec } = TIMEFRAME_WINDOWS[timeframe];
  const since = nowSec - windowSec;

  const rows = db
    .prepare(
      `SELECT
         CAST(recorded_at / ? AS INTEGER) * ? AS bucket_time,
         AVG(cpu_temp) AS cpu_temp,
         AVG(board_temp) AS board_temp,
         AVG(disk_temp) AS disk_temp,
         MAX(max_temp) AS max_temp
       FROM node_temperature_samples
       WHERE cluster_id = ? AND node = ? AND recorded_at >= ?
       GROUP BY CAST(recorded_at / ? AS INTEGER)
       ORDER BY bucket_time ASC`
    )
    .all(bucketSec, bucketSec, clusterId, node, since, bucketSec) as unknown as Array<{
    bucket_time: number;
    cpu_temp: number | null;
    board_temp: number | null;
    disk_temp: number | null;
    max_temp: number | null;
  }>;

  return rows.map((r) => ({
    time: r.bucket_time,
    cpuTemp: r.cpu_temp !== null ? roundTemp(r.cpu_temp) : null,
    boardTemp: r.board_temp !== null ? roundTemp(r.board_temp) : null,
    diskTemp: r.disk_temp !== null ? roundTemp(r.disk_temp) : null,
    maxTemp: r.max_temp !== null ? roundTemp(r.max_temp) : null,
  }));
}

export function compactTemperatureHistory(
  db: DatabaseSync,
  nowSec = Math.floor(Date.now() / 1000)
): void {
  const maxAgeCutoff = nowSec - 366 * 86_400;
  db.prepare('DELETE FROM node_temperature_samples WHERE recorded_at < ?').run(maxAgeCutoff);

  const downsampleRange = (startSec: number, endSec: number, bucketSec: number) => {
    const candidates = db
      .prepare(
        `SELECT cluster_id, node, CAST(recorded_at / ? AS INTEGER) AS bucket, COUNT(*) AS cnt
         FROM node_temperature_samples
         WHERE recorded_at >= ? AND recorded_at < ?
         GROUP BY cluster_id, node, bucket
         HAVING cnt > 1`
      )
      .all(bucketSec, startSec, endSec) as unknown as Array<{
      cluster_id: string;
      node: string;
      bucket: number;
      cnt: number;
    }>;

    if (candidates.length === 0) return;

    const selectAgg = db.prepare(
      `SELECT AVG(cpu_temp) AS cpu_temp, AVG(board_temp) AS board_temp, AVG(disk_temp) AS disk_temp, MAX(max_temp) AS max_temp
       FROM node_temperature_samples
       WHERE cluster_id = ? AND node = ? AND recorded_at >= ? AND recorded_at < ?`
    );
    const deleteBucket = db.prepare(
      `DELETE FROM node_temperature_samples
       WHERE cluster_id = ? AND node = ? AND recorded_at >= ? AND recorded_at < ?`
    );
    const insertAgg = db.prepare(
      `INSERT INTO node_temperature_samples (cluster_id, node, recorded_at, cpu_temp, board_temp, disk_temp, max_temp)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );

    db.exec('BEGIN');
    try {
      for (const c of candidates) {
        const bStart = c.bucket * bucketSec;
        const bEnd = bStart + bucketSec;
        const agg = selectAgg.get(c.cluster_id, c.node, bStart, bEnd) as {
          cpu_temp: number | null;
          board_temp: number | null;
          disk_temp: number | null;
          max_temp: number | null;
        };
        deleteBucket.run(c.cluster_id, c.node, bStart, bEnd);
        insertAgg.run(
          c.cluster_id,
          c.node,
          bStart + Math.floor(bucketSec / 2),
          agg.cpu_temp !== null ? roundTemp(agg.cpu_temp) : null,
          agg.board_temp !== null ? roundTemp(agg.board_temp) : null,
          agg.disk_temp !== null ? roundTemp(agg.disk_temp) : null,
          agg.max_temp !== null ? roundTemp(agg.max_temp) : null
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };

  // Older than 30 days -> 1-hour buckets
  downsampleRange(maxAgeCutoff, nowSec - 30 * 86_400, 3600);
  // 48 hours to 30 days -> 15-minute buckets
  downsampleRange(nowSec - 30 * 86_400, nowSec - 48 * 3600, 900);
}

export function startTemperaturePoller(
  db: DatabaseSync,
  config: AppConfig,
  options: { intervalMs?: number; initialDelayMs?: number } = {}
): () => void {
  const intervalMs = options.intervalMs ?? 60_000;
  const initialDelayMs = options.initialDelayMs ?? 4_000;
  let stopped = false;
  let running = false;
  let lastCompactAt = 0;

  const pollOnce = async () => {
    if (stopped || running) return;
    running = true;
    try {
      const clusters = db
        .prepare('SELECT * FROM clusters ORDER BY is_default DESC, created_at ASC')
        .all() as unknown as ClusterRow[];

      for (const cluster of clusters) {
        if (stopped) break;
        const pollRole: UserRole =
          cluster.ro_token_id && cluster.ro_token_secret_enc ? 'viewer' : 'admin';
        try {
          const nodes = await pveRequest<Array<{ node?: string; status?: string }>>(
            cluster,
            config.secretKey,
            'GET',
            '/cluster/resources',
            { query: { type: 'node' }, timeoutMs: 8_000, tokenRole: pollRole }
          );
          if (!Array.isArray(nodes)) continue;
          for (const n of nodes) {
            if (stopped) break;
            if (n?.node && n.status === 'online') {
              await collectNodeTemperatures(db, cluster, config.secretKey, n.node, {
                tokenRole: pollRole,
                bypassCache: true,
              }).catch(() => {});
            }
          }
        } catch {
          // Ignore unreachable cluster during background poll
        }
      }

      if (!stopped && Date.now() - lastCompactAt > 60 * 60_000) {
        lastCompactAt = Date.now();
        try {
          compactTemperatureHistory(db);
          pruneAuditLogs(db, config.auditRetentionDays);
          pruneExpiredSessions(db);
        } catch {
          // Non-fatal maintenance error
        }
      }
    } finally {
      running = false;
    }
  };

  const startTimer = setTimeout(() => {
    void pollOnce();
  }, initialDelayMs);
  startTimer.unref();

  const pollTimer = setInterval(() => {
    void pollOnce();
  }, intervalMs);
  pollTimer.unref();

  return () => {
    stopped = true;
    clearTimeout(startTimer);
    clearInterval(pollTimer);
  };
}
