# Changelog

All notable changes to **Vex** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.5.1] - 2026-12-03

### Security
- **Dependency Security Upgrades**: Upgraded `@fastify/static` (`^11.0.0`) and `vitest` (`^5.1.2`), resolving 12 advisories across `@fastify/static`, `glob`, `minimatch`, `tinypool`, and `vitest` (`0` vulnerabilities in `npm audit`).

### Added & Changed
- **Prebuilt GHCR Quick Start**: Updated `docker-compose.yml` and `README.md` to pull `ghcr.io/joemc-source/vex:latest` by default (`docker compose pull && docker compose up -d` for upgrades).
- **SSH Thermal Collector Script**: Added portable POSIX `scripts/vex-read-temps.sh` and copy-paste Proxmox node setup instructions for key-only, forced-command SSH temperature polling.
- **Security Policy & Governance**: Added `SECURITY.md` with GitHub Private Vulnerability Reporting guidance and simplified `CONTRIBUTING.md` for the read-only public release repository.

## [1.5.0] - 2026-12-03

### Security & Architecture Hardening
- **Canonical Path RBAC & Explicit Allow-Lists**: Decodes and canonically re-encodes Proxmox API paths segment-by-segment before RBAC checks (closing percent-encoding bypasses such as `/acc%65ss/users`) and replaces the default-allow GET deny-list with explicit per-role allow-lists for GET, POST, PUT, and DELETE.
- **Per-Role Proxmox API Tokens & Viewer Fail-Closed**: Added dedicated optional **Operator API Token** (`opTokenId`/`opTokenSecret`) support alongside Admin and Read-Only (`PVEAuditor`) tokens. Viewer requests now fail closed (`403`) instead of silently falling back to the admin token when no Read-Only token is configured.
- **Operator Parameter Allow-Listing**: Strictly allow-lists operator `vzdump` parameters (`vmid`, `storage`, `mode`, `compress`, `notes-template`) and snapshot parameters, blocking destructive flags (`remove`, `prune-backups`, `all`, `script`, `hookscript`) and restricting node host shells to admins.
- **Key-Only SSH with Host-Key Pinning (TOFU)**: Removed `root@pam` password fallback for SSH temperature polling. SSH sensor collection now requires an explicit SSH private key, pins server SHA-256 host key fingerprints per `(cluster, host, port)` in SQLite, rejects mismatches, and exposes pinned fingerprints + reset controls in **Settings**.
- **OIDC Account Takeover & ID Token Hardening**: Replaced unverified email/username auto-linking with immutable `(issuer, sub)` identity binding and explicit authenticated **Link / Unlink SSO** flows. Enforces HTTPS issuers/callbacks (except localhost), validates `id_token` `iss`, `aud`, `exp`, `nonce`, and `sub`, syncs admin group membership bidirectionally (with `token_version` revocation), and enforces local TOTP 2FA after OIDC sign-in.
- **Proxy, Rate-Limiting, Sessions & TOTP Hardening**:
  - Made `TRUST_PROXY` configurable (default `false`) and added IP-independent per-account login/TOTP rate limits plus single-use TOTP challenge tokens with a 5-attempt cap.
  - Added TOTP replay protection (`totp_last_step`) and required a valid TOTP or recovery code in addition to password to disable 2FA.
  - Added server-side `sessions` table for immediate revocation on logout and sliding 24h idle renewal (7d cap).
  - Replaced blocking `scryptSync` with async `scrypt` plus constant-time dummy verification on unknown users.
  - Added `COOKIE_SECURE=auto` default, `Content-Security-Policy` and HTTPS `Strict-Transport-Security` headers, audit log retention pruning, and random first-boot admin password generation (printed once to logs).
  - Added HKDF-SHA256 key derivation with domain separation (backwards-compatible with legacy ciphertexts and recovery codes) and versioned SQLite migrations (`PRAGMA user_version`).
  - Required credential re-entry when changing cluster host/port or downgrading TLS verification, validated node names on the temperature endpoint against the cluster's real node list, stripped internal cluster fields from non-admin responses, removed version/commit from unauthenticated `/api/health`, and added explicit confirmation prompts for privileged node console pop-out deep links.
  - Added a **Security Posture** summary card in **Settings** and paused hidden-tab polling on Node, Guest, and TaskTracker views.

## [1.4.0] - 2026-12-03

### Added
- **Node Temperature Telemetry & History Chart**: Added real-time and historical temperature monitoring on every Proxmox node's **Summary** page:
  - **Multi-Source Sensor Collection**: Automatically aggregates thermal readings from patched Proxmox `/nodes/{node}/status` (`thermalstate`/`sensors`), Linux sysfs (`/sys/class/hwmon` & `/sys/class/thermal`) over SSH (reusing configured `root@pam` credentials or an optional encrypted per-cluster SSH private key), and native Proxmox disk SMART temperatures (`disks/smart`) for SATA/NVMe/SCSI drives.
  - **Performance Telemetry Temperature Chart**: New **Temperature (°C)** area chart under **Performance Telemetry** synced with the `hour`, `day`, `week`, `month`, and `year` timeframe selector, plotting CPU, Board/Chipset, and Disk temperatures alongside live per-sensor readout pills and thermal status badges.
  - **Top Summary Temperature Gauge**: Added a 4th **Temperature** gauge card next to CPU, RAM, and Root Filesystem on the Node Summary page.
  - **SQLite History & Background Sampler**: Embedded `node_temperature_samples` table with a lightweight background poller (60s interval) and automatic retention compaction (15m rollups after 48h, 1h rollups after 30d, 366d retention).
  - **Cluster SSH Sensor Settings**: Optional per-cluster SSH username, port, and AES-256-GCM encrypted private key configuration in **Settings → Edit Cluster** (plus `PVE_SSH_USERNAME`, `PVE_SSH_PORT`, `PVE_SSH_PRIVATE_KEY` env vars) and SSH connectivity reporting in Cluster Test.

## [1.3.0] - 2026-12-02

### Added
- **Native Node System Upgrade UI**: Replaced the raw interactive `pveupgrade` terminal modal with a cohesive native Vex upgrade workflow (`NodeUpgradePanel`) that drives Proxmox's `pveupgrade` WebSocket behind the scenes:
  - 4-step visual progress stepper (`Prepare` → `Confirm` → `Install` → `Complete`), animated progress bar, live package step indicator, and parsed APT summary cards (upgraded, new, removed, download size, disk delta).
  - Native **Confirm & Install** and **Cancel** buttons for APT confirmation prompts, plus an optional **Auto-confirm** switch.
  - Guided edge-case handling: one-click **Refresh APT & Retry** for stale package indexes, inline **Settings** prompt when PAM credentials are missing, and quick-action buttons (`Keep Current Config`, `Install Maintainer Config`, `Show Diff`) plus manual input for rare `dpkg` config prompts.
  - Clean session completion with automatic updates refresh, kernel update reboot detection with a one-click **Reboot Node** action, a collapsible **Detailed Output** drawer, and an **Open Raw Shell** pop-out link.

## [1.2.1] - 2026-12-02

### Added
- **Seamless Passwordless Node Upgrades & Root Shell**: Optional encrypted Proxmox PAM credentials (`root@pam`) per cluster (`POST /access/ticket` with in-memory 90m ticket caching and automatic 401 refresh) so admin node shells and **Upgrade** (`pveupgrade`) terminals launch seamlessly without prompting for OS login.

## [1.2.0] - 2026-12-02

### Added
- **Unified App Versioning**: Single-source `VERSION` file, `CHANGELOG.md`, `npm run version:bump` script, dynamic `/api/health` version reporting, and version display in the sidebar, login page, and settings page.
- **Node APT System Upgrade & Changelogs**: Admin-only interactive `pveupgrade` terminal modal (`POST /nodes/{node}/termproxy` with `cmd=upgrade`) and per-package changelog viewer on the Node Updates tab.
- **Proxmox VE Parity**:
  - Live guest IP addresses & OS info via QEMU Guest Agent (`/agent/network-get-interfaces`, `/agent/get-osinfo`) and LXC `/interfaces`.
  - VM hardware & LXC resource CRUD (add disks, NICs, CD/DVD drives, LXC mount points; mount/eject ISOs; move disks/volumes; detach devices).
  - Dedicated guest **Backups** tab with Backup Now, Restore, Protect/Unprotect, and Delete.
  - Node SMART diagnostics modal and LVM / LVM-Thin / ZFS / Directory storage pool sub-tabs, plus Datacenter Storage CRUD (NFS, CIFS, PBS, Directory).
  - Node network interface CRUD (Linux bridges, bonds, VLANs) prior to Apply/Revert.
  - Guest migration modal (with live migration option for QEMU) and multi-select bulk actions bar on the Datacenter workloads table.
  - Proxmox VE Permissions CRUD (add PVE users, generate API tokens with one-time secret display, add/delete ACLs).
- **Security & Multi-User**:
  - Optional encrypted read-only Proxmox API token (`PVEAuditor`) per cluster for `viewer`-role isolation plus server-side blocking of sensitive `GET` routes for non-admin roles.
  - Built-in RFC 6238 TOTP 2FA with offline QR enrollment, 8 hashed one-time recovery codes, two-step login, self-service disable, and admin 2FA reset.
  - OIDC / Single Sign-On (Authorization Code + PKCE) with admin settings UI, optional auto-provisioning, and admin group mapping.
- **UX Enhancements**:
  - Live background task progress tracker pills with one-click log inspection.
  - Full-viewport pop-out console windows for noVNC and xterm.js.
  - Datacenter health & alerts bar, inline CPU/RAM micro-bars, and clickable colored tag filter chips.
  - Responsive mobile slide-over navigation drawer and sidebar user card.

## [1.1.0] - 2026-12-02

### Added
- Full Firewall management panel (`FirewallPanel`) across Datacenter, Node, QEMU VM, and LXC Container scopes with rule CRUD and RBAC enforcement.

### Changed
- Cleaned up repository documentation and examples for public release.

## [1.0.0] - 2026-12-02

### Added
- Initial release of **Vex** — Fastify + `node:sqlite` + React 19 + Tailwind CSS v4 Proxmox VE control plane.
- Multi-cluster management with AES-256-GCM encrypted Proxmox API tokens.
- Local user management, RBAC (`admin`, `operator`, `viewer`), session revocation, forced password change on first login, and security audit logging.
- Authenticated WebSocket proxies for noVNC and xterm.js consoles, disk-spooled ISO/template uploads, command palette (`Cmd+K` / `Ctrl+K`), dark/light themes, and multi-stage Docker packaging.
