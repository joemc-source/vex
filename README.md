# Vex

**A fast, modern web interface for Proxmox VE.**

[![Version](https://img.shields.io/badge/version-v1.5.1-f97316?style=flat-square)](CHANGELOG.md)
![License](https://img.shields.io/badge/license-MIT-22c55e?style=flat-square)
![Docker](https://img.shields.io/badge/docker-ready-2496ed?style=flat-square)
![Proxmox VE](https://img.shields.io/badge/Proxmox%20VE-8.x%20%7C%209.x-e57000?style=flat-square)

Vex is a lightweight, self-hosted control plane for **Proxmox VE**. Manage one or multiple Proxmox clusters from a clean dark-first interface — with full VM, LXC, storage, firewall, backup, console, and managed node-upgrade workflows, backed by built-in multi-user authentication, 2FA, and SSO.

![Vex Datacenter Overview](docs/screenshots/dashboard.png)

---

## Screenshots

| Node Summary & Temperature Telemetry | Virtual Machine Detail & Live Telemetry |
| :---: | :---: |
| ![Node Summary and Temperature Telemetry](docs/screenshots/node-summary.png) | ![VM Detail and Telemetry](docs/screenshots/guest-detail.png) |

<details>
<summary><strong>Security Posture, Per-Role Tokens, Pinned SSH Host Keys, 2FA &amp; OIDC Settings</strong></summary>

![Vex Settings and Security Posture](docs/screenshots/settings-security.png)

</details>

---

## Why Vex?

- **Multi-Cluster Overview** — Monitor and manage multiple Proxmox VE clusters from a single dashboard with live CPU/RAM usage, health alerts, tag filters, and bulk guest actions.
- **Node Temperature Telemetry** — Live and historical CPU, board/chipset, and disk temperature charts (`hour` to `year`) on every node's Summary page via SSH sysfs sensors, native Proxmox SMART, and patched PVE API fallback.
- **Full Proxmox Management** — Nodes, QEMU VMs, LXC containers, hardware/disk/ISO management, live migrations, snapshots, backups, storage pools (LVM, LVM-Thin, ZFS, Directory, NFS, CIFS, PBS), networking, SMART diagnostics, firewall rules, HA, and Proxmox permissions.
- **Managed Node System Upgrades** — Review available APT packages, inspect package changelogs, and apply upgrades through a guided visual progress UI with confirmation prompts, kernel reboot detection, and collapsible logs.
- **Built-in & Pop-Out Consoles** — Full noVNC graphical consoles and xterm.js terminals for nodes, VMs, and containers, with one-click full-screen pop-out windows.
- **Live Guest Details & Task Tracking** — See live IP addresses and OS info via QEMU Guest Agent and LXC interfaces, and follow running background tasks with real-time logs.
- **Multi-User Security Built In** — Local users with `admin`, `operator`, and `viewer` roles, TOTP two-factor authentication (with recovery codes), OIDC / Single Sign-On, optional read-only Proxmox token isolation for viewers, and an audit log.
- **Effortless Self-Hosting** — Ships as a single lightweight container with embedded SQLite. No external database, Redis, or extra services required.
- **Keyboard-First & Mobile Friendly** — Instant `Cmd+K` / `Ctrl+K` command palette, Light, Dark & System themes, and a responsive mobile navigation drawer.

---

## Quick Start (Docker Compose)

> **Requirements:** Docker and Docker Compose, plus network access to your Proxmox VE host (`port 8006`). Multi-arch (`linux/amd64`, `linux/arm64`) images are published on GitHub Container Registry (`ghcr.io/joemc-source/vex`).

1. **Create a directory and download `docker-compose.yml` and `.env.example`:**
   ```bash
   mkdir -p vex && cd vex
   curl -fsSLO https://raw.githubusercontent.com/joemc-source/vex/main/docker-compose.yml
   curl -fsSL https://raw.githubusercontent.com/joemc-source/vex/main/.env.example -o .env
   ```

2. **Generate an encryption key** and paste it into `VEX_SECRET_KEY` in `.env` (used via HKDF-SHA256 to encrypt your Proxmox credentials and sign sessions):
   ```bash
   openssl rand -hex 32
   ```
   > **Important:** If you leave `VEX_SECRET_KEY` blank, Vex auto-generates `.secret` inside `DATA_DIR` alongside `vex.db` (which does not protect against a volume-backup leak). Always set `VEX_SECRET_KEY` externally in production.
   > `COOKIE_SECURE=auto` (default) automatically marks session cookies `Secure` when accessed over HTTPS (set `TRUST_PROXY=1` or `TRUST_PROXY=loopback` when running behind a reverse proxy).

3. **Start Vex:**
   ```bash
   docker compose up -d
   ```
   *(Docker Compose binds to `127.0.0.1:8080` by default for reverse-proxy deployments; set `VEX_BIND_ADDRESS=0.0.0.0` in `.env` if exposing directly on your LAN.)*

4. **Sign in:**
   Open `http://localhost:8080` (or your HTTPS reverse proxy URL) in your browser.
   - If you did not set `VEX_ADMIN_PASSWORD` in `.env`, Vex generates a random initial password and prints it once in the container logs (`docker logs vex`) — you will be prompted to change it on first login.

<details>
<summary><strong>Building the Docker image from source</strong></summary>

```bash
git clone https://github.com/joemc-source/vex.git
cd vex
cp .env.example .env
# Uncomment `build: .` in docker-compose.yml (or run `docker build -t vex:local .`)
docker compose up -d --build
```

</details>

---

## Connecting Your Proxmox VE Cluster

Once signed in, go to **Settings → Clusters → Add Cluster** (or pre-seed your first cluster via `.env`).

### 1. Create Scoped Proxmox API Tokens (Recommended)
Rather than reusing `root@pam` with Privilege Separation disabled, create dedicated Proxmox users and per-role tokens so **Proxmox itself enforces least privilege**:

- **Admin token** (required): e.g. `vex-admin@pve!admin` with `Administrator` on `/`.
- **Operator token** (recommended for `operator` users): e.g. `vex-operator@pve!operator` with a custom `VexOperator` role (`Datastore.Audit,Datastore.AllocateSpace,Pool.Audit,SDN.Audit,Sys.Audit,VM.Audit,VM.Backup,VM.Console,VM.GuestAgent.Audit,VM.PowerMgmt,VM.Snapshot,VM.Snapshot.Rollback`).
- **Read-Only token** (required for `viewer` users): e.g. `vex-viewer@pve!viewer` with the built-in `PVEAuditor` role (`privsep=1`). Viewer accounts **fail closed** (return HTTP 403) until a Read-Only token is configured.

### 2. Role Permissions Summary
- **Admin**: Full Proxmox management, node host shell, managed APT upgrades, cluster/user/OIDC settings, and audit logs.
- **Operator**: VM/LXC power actions, guest consoles (`noVNC`/`xterm.js`), snapshots (create, rollback, delete), non-destructive single-guest backups (`vzdump` with strict parameter allow-listing), and read access to cluster/node telemetry and task logs. Cannot delete guests, open node host shells, or modify firewall/storage/access/network config.
- **Viewer**: Read-only monitoring via explicit GET allow-list and the cluster's Read-Only (`PVEAuditor`) token.

### 3. Optional: Passwordless Node Shell & Upgrades (`root@pam`)
Proxmox requires a PAM ticket (not an API token) to open a passwordless node shell or run managed `pveupgrade` sessions. Add optional `root@pam` credentials under **Settings → Edit Cluster → Optional Proxmox PAM Login**. These credentials are used **only** for admin node terminals and are never sent over SSH.

### 4. Optional: Key-Only SSH Temperature Sensors (Host-Key Pinned)
To collect CPU and board/chipset temperatures from `/sys/class/hwmon` and `/sys/class/thermal` without installing `lm-sensors`:

1. **Generate a dedicated SSH keypair** (on your workstation or Proxmox host):
   ```bash
   ssh-keygen -t ed25519 -N "" -C "vex-sensors@vex" -f ./vex_sensors_ed25519
   ```
2. **Install [`scripts/vex-read-temps.sh`](scripts/vex-read-temps.sh) and create a locked non-root user on each Proxmox node:**
   ```bash
   curl -fsSL https://raw.githubusercontent.com/joemc-source/vex/main/scripts/vex-read-temps.sh -o /usr/local/bin/vex-read-temps
   chmod 755 /usr/local/bin/vex-read-temps

   useradd --system --create-home --shell /bin/sh vex-sensors
   passwd -l vex-sensors
   install -d -m 700 -o vex-sensors -g vex-sensors /home/vex-sensors/.ssh
   ```
3. **Restrict the public key to the read-only sensor script** in `/home/vex-sensors/.ssh/authorized_keys` (`chmod 600`, owned by `vex-sensors:vex-sensors`):
   ```text
   command="/usr/local/bin/vex-read-temps",restrict ssh-ed25519 <PASTE_PUBLIC_KEY_HERE>
   ```
4. **Paste the private key** (`vex_sensors_ed25519`) under **Settings → Edit Cluster → Optional SSH Key** with username `vex-sensors`.
5. Vex pins each node's SSH host key fingerprint on first connection (TOFU) and rejects mismatches; inspect or reset pinned keys under **Settings → Proxmox VE Connections**.
6. Physical disk SMART temperatures work automatically via the Proxmox API token without SSH.

---

## Running Behind a Reverse Proxy (HTTPS)

Vex uses WebSockets for **noVNC**, **xterm.js**, and **Managed System Upgrades**. When placing Vex behind Nginx, Caddy, or Traefik:

1. Set `TRUST_PROXY=1` (or your proxy CIDR/keyword such as `loopback`) in `.env` so Vex trusts `X-Forwarded-For` and `X-Forwarded-Proto` only from your reverse proxy.
2. Keep `COOKIE_SECURE=auto` (or set `COOKIE_SECURE=true`) in `.env`.
3. Ensure WebSocket upgrade headers are forwarded to Vex (`port 8080`).

**Nginx example:**
```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 3600s;
}
```

**Caddy example:**
```caddy
vex.example.com {
    reverse_proxy 127.0.0.1:8080
}
```
*(Caddy forwards WebSockets automatically.)*

---

## Configuration

All settings can be configured in `.env` (see [`.env.example`](.env.example)).

| Variable | Default | Description |
| :--- | :--- | :--- |
| `VEX_SECRET_KEY` | *(auto-generated)* | 64-char hex key used with HKDF-SHA256 to encrypt stored Proxmox credentials and sign sessions (`openssl rand -hex 32`). Set explicitly in production so the key is not stored alongside `vex.db`. |
| `PORT` | `8080` | Port Vex listens on inside the container. |
| `HOST` | `0.0.0.0` | Interface address to bind. |
| `DATA_DIR` | `/app/data` *(Docker)* / `./data` | Directory where Vex stores its SQLite database and state. |
| `COOKIE_SECURE` | `auto` | `auto` sets `Secure` on HTTPS requests; set `true` or `false` to force. |
| `TRUST_PROXY` | `false` | Set to `1` (hop count), `loopback`, or proxy CIDRs when behind Nginx/Caddy/Traefik. Keep `false` when exposed directly. |
| `AUDIT_RETENTION_DAYS` | `90` | Number of days to retain audit log entries (pruned automatically). |
| `VEX_ADMIN_USERNAME` | `admin` | Initial admin username created on first boot. |
| `VEX_ADMIN_PASSWORD` | *(random, printed once)* | Optional initial admin password created on first boot. |
| `PVE_CLUSTER_NAME` | `Proxmox` | Optional display name for an auto-seeded first cluster. |
| `PVE_HOST` | — | Optional Proxmox host/IP to seed on first boot. |
| `PVE_PORT` | `8006` | Proxmox API port for the auto-seeded cluster. |
| `PVE_TOKEN_ID` | — | Primary admin Proxmox API token ID (e.g. `vex-admin@pve!admin`). |
| `PVE_TOKEN_SECRET` | — | Primary admin Proxmox API token secret. |
| `PVE_OP_TOKEN_ID` | — | Optional scoped operator Proxmox API token ID (e.g. `vex-operator@pve!operator`). |
| `PVE_OP_TOKEN_SECRET` | — | Optional scoped operator Proxmox API token secret. |
| `PVE_RO_TOKEN_ID` | — | Optional read-only `PVEAuditor` token ID (e.g. `vex-viewer@pve!viewer`, required for viewers). |
| `PVE_RO_TOKEN_SECRET` | — | Optional read-only `PVEAuditor` token secret. |
| `PVE_PAM_USERNAME` | — | Optional PAM username (`root@pam`) for passwordless admin node shell & upgrades only. |
| `PVE_PAM_PASSWORD` | — | Optional PAM password for passwordless admin node shell & upgrades only (never sent over SSH). |
| `PVE_SSH_USERNAME` | `vex-sensors` | Optional SSH username for key-only node thermal sensor polling. |
| `PVE_SSH_PORT` | `22` | Optional SSH port for key-only node thermal sensor polling. |
| `PVE_SSH_PRIVATE_KEY` | — | Optional PEM/OpenSSH private key for key-only SSH node temperature polling. |
| `PVE_VERIFY_SSL` | `false` | Set to `true` if your Proxmox host uses a trusted SSL certificate. |

> **Deployment Note:** Rate-limit buckets, PAM ticket caches, one-time console session tickets, and temperature caches are held in process memory, so Vex is designed to run as a single process instance.

---

## Updating & Backups

### Updating Vex
```bash
docker compose pull
docker compose up -d
```

### Backups
All Vex state (users, 2FA/OIDC settings, encrypted cluster credentials, and audit logs) lives inside the `/app/data` volume (`vex_data` in Docker Compose). Back up that volume along with your `.env` file (specifically `VEX_SECRET_KEY`) so encrypted credentials remain readable on restore.

---

## Troubleshooting

- **Can't stay logged in over HTTP (`http://...`):** Make sure `COOKIE_SECURE=false` is set in `.env` and restart the container. Switch it back to `true` once behind HTTPS.
- **Consoles or System Upgrades fail to connect:** Check that your reverse proxy forwards `Upgrade` and `Connection` WebSocket headers and has a generous read timeout (e.g. `3600s`).
- **Node Shell or System Upgrade asks for `login:`:** Add your optional `root@pam` credentials under **Settings → Edit Cluster** so Vex can authenticate the Proxmox terminal session automatically.
- **SSL certificate error when adding a cluster:** Proxmox ships with a self-signed certificate by default. Leave **Verify SSL** unchecked in cluster settings unless Proxmox uses a certificate trusted by the container.

---

<details>
<summary><strong>Running without Docker (Node.js 22+)</strong></summary>

Requires **Node.js 22+** (for built-in `node:sqlite`):

```bash
npm run install:all
cp .env.example .env
npm run dev
```

For production builds:

```bash
npm run build
NODE_ENV=production node backend/dist/index.js
```

</details>

---

## More Information

- **Release History:** [CHANGELOG.md](CHANGELOG.md)
- **Security Policy & Vulnerability Reporting:** [SECURITY.md](SECURITY.md)
- **Bug Reports & Feature Requests:** Open an issue — see [CONTRIBUTING.md](CONTRIBUTING.md)
- **License:** MIT
