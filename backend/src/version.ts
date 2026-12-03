import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveAppVersion(): string {
  const envVersion = process.env.VEX_VERSION?.trim();
  if (envVersion) return envVersion.replace(/^v/, '');

  const candidates = [
    path.resolve(__dirname, '../../VERSION'),
    path.resolve(__dirname, '../../../VERSION'),
  ];

  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf8').trim();
        if (raw) return raw.replace(/^v/, '');
      }
    } catch {
      // fall through
    }
  }

  try {
    const pkgPath = path.resolve(__dirname, '../package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    if (pkg.version) return pkg.version.trim();
  } catch {
    // fall through
  }

  return '0.0.0-dev';
}

export const APP_VERSION = resolveAppVersion();
export const APP_COMMIT = process.env.VEX_COMMIT_SHA?.trim() || null;
