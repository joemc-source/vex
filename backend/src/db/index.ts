import crypto from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config.js';
import { encryptSecret, hashPasswordSync } from './crypto.js';

export type UserRole = 'admin' | 'operator' | 'viewer';

export interface UserRow {
  id: string;
  username: string;
  display_name: string;
  email: string;
  password_hash: string;
  role: UserRole;
  enabled: number;
  must_change_password: number;
  token_version: number;
  totp_secret_enc: string | null;
  totp_enabled: number;
  totp_recovery_hashes: string | null;
  totp_last_step: number | null;
  oidc_issuer: string | null;
  oidc_subject: string | null;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
}

export interface ClusterRow {
  id: string;
  name: string;
  host: string;
  port: number;
  token_id: string;
  token_secret_enc: string;
  op_token_id: string | null;
  op_token_secret_enc: string | null;
  ro_token_id: string | null;
  ro_token_secret_enc: string | null;
  pam_username: string | null;
  pam_password_enc: string | null;
  ssh_username: string | null;
  ssh_port: number;
  ssh_private_key_enc: string | null;
  verify_ssl: number;
  is_default: number;
  created_at: string;
  updated_at: string;
}

export interface SessionRow {
  id: string;
  user_id: string;
  token_version: number;
  created_at: number;
  expires_at: number;
  last_seen_at: number;
  ip: string | null;
}

export interface ClusterSshHostKeyRow {
  cluster_id: string;
  host: string;
  port: number;
  fingerprint: string;
  key_type: string;
  first_seen_at: string;
  last_seen_at: string;
}

export interface AppSettingRow {
  key: string;
  value: string;
  updated_at: string;
}

export interface AuditLogRow {
  id: number;
  user_id: string | null;
  username: string | null;
  action: string;
  target: string;
  method: string;
  status: number;
  details: string | null;
  ip: string | null;
  created_at: string;
}

export interface AppDb {
  raw: DatabaseSync;
  initialAdminPassword: string | null;
  close(): void;
}

function addColumnIfMissing(db: DatabaseSync, table: string, column: string, ddl: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl};`);
  }
}

const MIGRATIONS: Array<{ version: number; up: (db: DatabaseSync) => void }> = [
  {
    version: 1,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL UNIQUE,
          display_name TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL CHECK(role IN ('admin', 'operator', 'viewer')),
          enabled INTEGER NOT NULL DEFAULT 1,
          must_change_password INTEGER NOT NULL DEFAULT 0,
          token_version INTEGER NOT NULL DEFAULT 1,
          totp_secret_enc TEXT DEFAULT NULL,
          totp_enabled INTEGER NOT NULL DEFAULT 0,
          totp_recovery_hashes TEXT DEFAULT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          last_login_at TEXT
        );

        CREATE TABLE IF NOT EXISTS clusters (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          host TEXT NOT NULL,
          port INTEGER NOT NULL DEFAULT 8006,
          token_id TEXT NOT NULL,
          token_secret_enc TEXT NOT NULL,
          ro_token_id TEXT DEFAULT NULL,
          ro_token_secret_enc TEXT DEFAULT NULL,
          pam_username TEXT DEFAULT NULL,
          pam_password_enc TEXT DEFAULT NULL,
          ssh_username TEXT DEFAULT NULL,
          ssh_port INTEGER NOT NULL DEFAULT 22,
          ssh_private_key_enc TEXT DEFAULT NULL,
          verify_ssl INTEGER NOT NULL DEFAULT 0,
          is_default INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS audit_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id TEXT,
          username TEXT,
          action TEXT NOT NULL,
          target TEXT NOT NULL,
          method TEXT NOT NULL,
          status INTEGER NOT NULL,
          details TEXT,
          ip TEXT,
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);

        CREATE TABLE IF NOT EXISTS node_temperature_samples (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          cluster_id TEXT NOT NULL,
          node TEXT NOT NULL,
          recorded_at INTEGER NOT NULL,
          cpu_temp REAL DEFAULT NULL,
          board_temp REAL DEFAULT NULL,
          disk_temp REAL DEFAULT NULL,
          max_temp REAL DEFAULT NULL,
          FOREIGN KEY (cluster_id) REFERENCES clusters(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_node_temp_lookup
          ON node_temperature_samples(cluster_id, node, recorded_at);
      `);

      // Idempotent column backfills for pre-migration databases
      addColumnIfMissing(db, 'users', 'token_version', 'INTEGER NOT NULL DEFAULT 1');
      addColumnIfMissing(db, 'users', 'totp_secret_enc', 'TEXT DEFAULT NULL');
      addColumnIfMissing(db, 'users', 'totp_enabled', 'INTEGER NOT NULL DEFAULT 0');
      addColumnIfMissing(db, 'users', 'totp_recovery_hashes', 'TEXT DEFAULT NULL');

      addColumnIfMissing(db, 'clusters', 'ro_token_id', 'TEXT DEFAULT NULL');
      addColumnIfMissing(db, 'clusters', 'ro_token_secret_enc', 'TEXT DEFAULT NULL');
      addColumnIfMissing(db, 'clusters', 'pam_username', 'TEXT DEFAULT NULL');
      addColumnIfMissing(db, 'clusters', 'pam_password_enc', 'TEXT DEFAULT NULL');
      addColumnIfMissing(db, 'clusters', 'ssh_username', 'TEXT DEFAULT NULL');
      addColumnIfMissing(db, 'clusters', 'ssh_port', 'INTEGER NOT NULL DEFAULT 22');
      addColumnIfMissing(db, 'clusters', 'ssh_private_key_enc', 'TEXT DEFAULT NULL');
    },
  },
  {
    version: 2,
    up(db) {
      addColumnIfMissing(db, 'users', 'totp_last_step', 'INTEGER DEFAULT NULL');
      addColumnIfMissing(db, 'users', 'oidc_issuer', 'TEXT DEFAULT NULL');
      addColumnIfMissing(db, 'users', 'oidc_subject', 'TEXT DEFAULT NULL');
      addColumnIfMissing(db, 'clusters', 'op_token_id', 'TEXT DEFAULT NULL');
      addColumnIfMissing(db, 'clusters', 'op_token_secret_enc', 'TEXT DEFAULT NULL');

      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_oidc_identity
          ON users(oidc_issuer, oidc_subject)
          WHERE oidc_issuer IS NOT NULL AND oidc_subject IS NOT NULL;

        CREATE INDEX IF NOT EXISTS idx_users_username_lower
          ON users(LOWER(username));

        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          token_version INTEGER NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          last_seen_at INTEGER NOT NULL,
          ip TEXT DEFAULT NULL,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
        CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

        CREATE TABLE IF NOT EXISTS cluster_ssh_host_keys (
          cluster_id TEXT NOT NULL,
          host TEXT NOT NULL,
          port INTEGER NOT NULL DEFAULT 22,
          fingerprint TEXT NOT NULL,
          key_type TEXT NOT NULL DEFAULT '',
          first_seen_at TEXT NOT NULL,
          last_seen_at TEXT NOT NULL,
          PRIMARY KEY (cluster_id, host, port),
          FOREIGN KEY (cluster_id) REFERENCES clusters(id) ON DELETE CASCADE
        );
      `);
    },
  },
];

function runMigrations(db: DatabaseSync): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  let currentVersion = row?.user_version ?? 0;

  for (const m of MIGRATIONS) {
    if (m.version > currentVersion) {
      db.exec('BEGIN');
      try {
        m.up(db);
        db.exec(`PRAGMA user_version = ${m.version};`);
        db.exec('COMMIT');
        currentVersion = m.version;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
  }
}

export function initDatabase(config: AppConfig, dbFileName = 'vex.db'): AppDb {
  const dbPath = dbFileName === ':memory:' ? ':memory:' : path.join(config.dataDir, dbFileName);
  const db = new DatabaseSync(dbPath);

  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');

  runMigrations(db);

  let initialAdminPassword: string | null = null;
  const userCount = db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
  if (userCount.count === 0) {
    const now = new Date().toISOString();
    const generated = config.adminPassword ? null : crypto.randomBytes(15).toString('base64url');
    const initialPassword = config.adminPassword ?? generated!;
    const mustChange = config.adminPassword ? 0 : 1;
    initialAdminPassword = generated;

    db.prepare(
      `INSERT INTO users (id, username, display_name, email, password_hash, role, enabled, must_change_password, token_version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'admin', 1, ?, 1, ?, ?)`
    ).run(
      crypto.randomUUID(),
      config.adminUsername,
      'Administrator',
      '',
      hashPasswordSync(initialPassword),
      mustChange,
      now,
      now
    );

    if (generated) {
      console.warn(
        `[vex] =========================================================================`
      );
      console.warn(
        `[vex] First-boot admin user '${config.adminUsername}' created with generated password:`
      );
      console.warn(`[vex]   ${generated}`);
      console.warn(
        `[vex] Password change will be required on first login. Set VEX_ADMIN_PASSWORD to pre-seed.`
      );
      console.warn(
        `[vex] =========================================================================`
      );
    }
  }

  const clusterCount = db.prepare('SELECT COUNT(*) AS count FROM clusters').get() as {
    count: number;
  };
  if (
    clusterCount.count === 0 &&
    config.pveHost &&
    config.pveTokenId &&
    config.pveTokenSecret
  ) {
    const now = new Date().toISOString();
    const pamPassword = config.pvePamPassword;
    const pamUsername = pamPassword ? (config.pvePamUsername || 'root@pam') : null;
    const sshPrivateKey = config.pveSshPrivateKey;
    const sshUsername = config.pveSshUsername || (sshPrivateKey ? 'vex-sensors' : null);
    const hasOpToken = Boolean(config.pveOpTokenId && config.pveOpTokenSecret);
    const hasRoToken = Boolean(config.pveRoTokenId && config.pveRoTokenSecret);

    db.prepare(
      `INSERT INTO clusters (id, name, host, port, token_id, token_secret_enc, op_token_id, op_token_secret_enc, ro_token_id, ro_token_secret_enc, pam_username, pam_password_enc, ssh_username, ssh_port, ssh_private_key_enc, verify_ssl, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      crypto.randomUUID(),
      config.pveClusterName,
      config.pveHost,
      config.pvePort,
      config.pveTokenId,
      encryptSecret(config.pveTokenSecret, config.secretKey),
      hasOpToken ? config.pveOpTokenId : null,
      hasOpToken ? encryptSecret(config.pveOpTokenSecret!, config.secretKey) : null,
      hasRoToken ? config.pveRoTokenId : null,
      hasRoToken ? encryptSecret(config.pveRoTokenSecret!, config.secretKey) : null,
      pamUsername,
      pamPassword ? encryptSecret(pamPassword, config.secretKey) : null,
      sshUsername,
      config.pveSshPort,
      sshPrivateKey ? encryptSecret(sshPrivateKey, config.secretKey) : null,
      config.pveVerifySsl ? 1 : 0,
      now,
      now
    );
  }

  return {
    raw: db,
    initialAdminPassword,
    close() {
      db.close();
    },
  };
}

export function recordAuditLog(
  db: DatabaseSync,
  entry: {
    userId?: string | null;
    username?: string | null;
    action: string;
    target: string;
    method: string;
    status: number;
    details?: string | null;
    ip?: string | null;
  }
): void {
  db.prepare(
    `INSERT INTO audit_logs (user_id, username, action, target, method, status, details, ip, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    entry.userId ?? null,
    entry.username ?? null,
    entry.action,
    entry.target,
    entry.method,
    entry.status,
    entry.details ?? null,
    entry.ip ?? null,
    new Date().toISOString()
  );
}

export function pruneAuditLogs(
  db: DatabaseSync,
  retentionDays = 90,
  maxRows = 50_000,
  nowMs = Date.now()
): void {
  const cutoffIso = new Date(nowMs - retentionDays * 86_400_000).toISOString();
  db.prepare('DELETE FROM audit_logs WHERE created_at < ?').run(cutoffIso);

  const countRow = db.prepare('SELECT COUNT(*) AS count FROM audit_logs').get() as { count: number };
  if (countRow.count > maxRows) {
    const excess = countRow.count - maxRows;
    db.prepare(
      `DELETE FROM audit_logs WHERE id IN (
         SELECT id FROM audit_logs ORDER BY id ASC LIMIT ?
       )`
    ).run(excess);
  }
}

export function pruneExpiredSessions(db: DatabaseSync, nowSec = Math.floor(Date.now() / 1000)): void {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowSec);
}
