#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const rawArg = (process.argv[2] ?? '').trim().replace(/^v/, '');
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

if (!SEMVER_RE.test(rawArg)) {
  console.error('Usage: npm run version:bump -- <major.minor.patch>');
  console.error('Example: npm run version:bump -- 1.3.0');
  process.exit(1);
}

// 1. Update root VERSION file
fs.writeFileSync(path.join(rootDir, 'VERSION'), `${rawArg}\n`, 'utf8');

// 2. Sync package.json files
const pkgPaths = [
  path.join(rootDir, 'package.json'),
  path.join(rootDir, 'backend', 'package.json'),
  path.join(rootDir, 'frontend', 'package.json'),
];

for (const pkgPath of pkgPaths) {
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  pkg.version = rawArg;
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
}

// 3. Update version badge in README.md if present
const readmePath = path.join(rootDir, 'README.md');
if (fs.existsSync(readmePath)) {
  const readme = fs.readFileSync(readmePath, 'utf8');
  const updated = readme.replace(
    /(\!\[Version\]\(https:\/\/img\.shields\.io\/badge\/version-v)[^-)]+(--?[^)]*\))/g,
    `$1${rawArg}$2`
  );
  if (updated !== readme) {
    fs.writeFileSync(readmePath, updated, 'utf8');
  }
}

console.log(`Updated Vex version to ${rawArg} across VERSION, package.json files, and README.md.`);
console.log('Next steps:');
console.log(`  1. Add release notes under ## [${rawArg}] in CHANGELOG.md`);
console.log(`  2. Open a PR to main, then tag after merge: git tag v${rawArg} && git push origin v${rawArg}`);
