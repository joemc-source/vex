import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export type CookieSecureMode = 'auto' | boolean;
export type TrustProxySetting = boolean | number | string | string[];

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  secretKey: string;
  cookieSecure: CookieSecureMode;
  trustProxy: TrustProxySetting;
  auditRetentionDays: number;
  adminUsername: string;
  adminPassword: string | null;
  pveClusterName: string;
  pveHost: string | null;
  pvePort: number;
  pveTokenId: string | null;
  pveTokenSecret: string | null;
  pveOpTokenId: string | null;
  pveOpTokenSecret: string | null;
  pveRoTokenId: string | null;
  pveRoTokenSecret: string | null;
  pvePamUsername: string | null;
  pvePamPassword: string | null;
  pveSshUsername: string | null;
  pveSshPort: number;
  pveSshPrivateKey: string | null;
  pveVerifySsl: boolean;
}

function parseValidPort(raw: unknown, fallback: number, name: string): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new Error(`Invalid ${name}: must be an integer between 1 and 65535`);
  }
  return num;
}

function parsePositiveInt(raw: unknown, fallback: number, name: string, max = 3650): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > max) {
    throw new Error(`Invalid ${name}: must be an integer between 1 and ${max}`);
  }
  return num;
}

export function parseCookieSecure(raw: unknown): CookieSecureMode {
  if (typeof raw === 'boolean') return raw;
  if (raw === undefined || raw === null || raw === '') return 'auto';
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === 'auto') return 'auto';
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  throw new Error("Invalid COOKIE_SECURE: expected 'auto', 'true', or 'false'");
}

export function parseTrustProxy(raw: unknown): TrustProxySetting {
  if (typeof raw === 'boolean' || typeof raw === 'number' || Array.isArray(raw)) {
    return raw;
  }
  if (raw === undefined || raw === null || raw === '') return false;
  const trimmed = String(raw).trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'false' || lower === '0' || lower === 'off' || lower === 'no') return false;
  if (lower === 'true' || lower === 'on' || lower === 'yes') return true;
  if (/^\d+$/.test(trimmed)) {
    const hops = Number(trimmed);
    if (hops >= 1 && hops <= 10) return hops;
    throw new Error('Invalid TRUST_PROXY hop count: must be between 1 and 10');
  }
  if (trimmed.includes(',')) {
    return trimmed
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return trimmed;
}

function resolveSecretKey(dataDir: string): string {
  const rawEnv = process.env.VEX_SECRET_KEY;
  if (rawEnv !== undefined && rawEnv.trim() !== '') {
    const envKey = rawEnv.trim();
    if (envKey.length < 16) {
      throw new Error('VEX_SECRET_KEY must be at least 16 characters long');
    }
    if (envKey.length < 32 && process.env.NODE_ENV !== 'test') {
      console.warn(
        '[vex] VEX_SECRET_KEY is shorter than 32 characters. Generate a 64-char hex key with `openssl rand -hex 32` for strong encryption at rest.'
      );
    }
    return envKey;
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const secretFile = path.join(dataDir, '.secret');
  if (fs.existsSync(secretFile)) {
    const saved = fs.readFileSync(secretFile, 'utf8').trim();
    if (saved.length >= 32) {
      return saved;
    }
  }

  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(secretFile, generated, { mode: 0o600 });
  console.warn(
    `[vex] VEX_SECRET_KEY not set — generated and persisted a local secret key in ${secretFile}. Set VEX_SECRET_KEY externally in production so the key is not stored alongside vex.db.`
  );
  return generated;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const dataDir = path.resolve(overrides.dataDir ?? process.env.DATA_DIR ?? './data');
  fs.mkdirSync(dataDir, { recursive: true });

  const port = parseValidPort(overrides.port ?? process.env.PORT, 8080, 'PORT');
  const host = overrides.host ?? process.env.HOST ?? '0.0.0.0';
  const cookieSecure =
    overrides.cookieSecure !== undefined
      ? parseCookieSecure(overrides.cookieSecure)
      : parseCookieSecure(process.env.COOKIE_SECURE);
  const trustProxy =
    overrides.trustProxy !== undefined
      ? parseTrustProxy(overrides.trustProxy)
      : parseTrustProxy(process.env.TRUST_PROXY);
  const auditRetentionDays = parsePositiveInt(
    overrides.auditRetentionDays ?? process.env.AUDIT_RETENTION_DAYS,
    90,
    'AUDIT_RETENTION_DAYS'
  );

  const secretKey = overrides.secretKey ?? resolveSecretKey(dataDir);
  if (secretKey.length < 16) {
    throw new Error('secretKey must be at least 16 characters long');
  }

  return {
    port,
    host,
    dataDir,
    secretKey,
    cookieSecure,
    trustProxy,
    auditRetentionDays,
    adminUsername: overrides.adminUsername ?? (process.env.VEX_ADMIN_USERNAME?.trim() || 'admin'),
    adminPassword:
      overrides.adminPassword !== undefined
        ? overrides.adminPassword
        : process.env.VEX_ADMIN_PASSWORD?.trim() || null,
    pveClusterName: overrides.pveClusterName ?? (process.env.PVE_CLUSTER_NAME?.trim() || 'Proxmox'),
    pveHost:
      overrides.pveHost !== undefined ? overrides.pveHost : process.env.PVE_HOST?.trim() || null,
    pvePort: parseValidPort(overrides.pvePort ?? process.env.PVE_PORT, 8006, 'PVE_PORT'),
    pveTokenId:
      overrides.pveTokenId !== undefined
        ? overrides.pveTokenId
        : process.env.PVE_TOKEN_ID?.trim() || null,
    pveTokenSecret:
      overrides.pveTokenSecret !== undefined
        ? overrides.pveTokenSecret
        : process.env.PVE_TOKEN_SECRET?.trim() || null,
    pveOpTokenId:
      overrides.pveOpTokenId !== undefined
        ? overrides.pveOpTokenId
        : process.env.PVE_OP_TOKEN_ID?.trim() || null,
    pveOpTokenSecret:
      overrides.pveOpTokenSecret !== undefined
        ? overrides.pveOpTokenSecret
        : process.env.PVE_OP_TOKEN_SECRET?.trim() || null,
    pveRoTokenId:
      overrides.pveRoTokenId !== undefined
        ? overrides.pveRoTokenId
        : process.env.PVE_RO_TOKEN_ID?.trim() || null,
    pveRoTokenSecret:
      overrides.pveRoTokenSecret !== undefined
        ? overrides.pveRoTokenSecret
        : process.env.PVE_RO_TOKEN_SECRET?.trim() || null,
    pvePamUsername:
      overrides.pvePamUsername !== undefined
        ? overrides.pvePamUsername
        : process.env.PVE_PAM_USERNAME?.trim() || null,
    pvePamPassword:
      overrides.pvePamPassword !== undefined
        ? overrides.pvePamPassword
        : process.env.PVE_PAM_PASSWORD?.trim() || null,
    pveSshUsername:
      overrides.pveSshUsername !== undefined
        ? overrides.pveSshUsername
        : process.env.PVE_SSH_USERNAME?.trim() || null,
    pveSshPort: parseValidPort(overrides.pveSshPort ?? process.env.PVE_SSH_PORT, 22, 'PVE_SSH_PORT'),
    pveSshPrivateKey:
      overrides.pveSshPrivateKey !== undefined
        ? overrides.pveSshPrivateKey
        : process.env.PVE_SSH_PRIVATE_KEY?.trim() || null,
    pveVerifySsl:
      overrides.pveVerifySsl ?? process.env.PVE_VERIFY_SSL === 'true',
  };
}
