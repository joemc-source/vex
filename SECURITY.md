# Security Policy

## Supported Versions

Security updates are provided for the latest minor release line of Vex:

| Version | Supported |
| :--- | :--- |
| `1.5.x` | Yes |
| `< 1.5.0` | No |

## Reporting a Vulnerability

Because Vex manages privileged Proxmox VE API tokens and optional node credentials, **please do not report security vulnerabilities in public GitHub Issues**.

Instead, submit a confidential report using **GitHub Private Vulnerability Reporting**:

- https://github.com/joemc-source/vex/security/advisories/new

Please include as much of the following as possible:
- Affected Vex version and deployment method (Docker / Node.js, reverse proxy setup)
- Clear description of the vulnerability and potential impact
- Reproduction steps or proof-of-concept (with sensitive hostnames, IPs, and credentials removed)

Reports are acknowledged as quickly as possible and coordinated fixes will be published via a security release and `CHANGELOG.md`.

## Production Deployment Hardening Checklist

When deploying Vex in production or shared environments:
1. **Set `VEX_SECRET_KEY` explicitly** (`openssl rand -hex 32`) outside the data volume so SQLite backups do not contain the encryption key.
2. **Run behind HTTPS** (Nginx, Caddy, or Traefik) with `TRUST_PROXY` scoped to your reverse proxy (`1` or `loopback`) and `COOKIE_SECURE=auto` (or `true`).
3. **Use per-role Proxmox API tokens** (separate Admin, scoped `VexOperator`, and `PVEAuditor` Viewer tokens) instead of reusing `root@pam` everywhere.
4. **Enable TOTP 2FA** (and/or hardened OIDC SSO) for all interactive accounts.
5. **Restrict optional SSH temperature polling** to a password-locked non-root account (`vex-sensors`) with a forced command (`command="/usr/local/bin/vex-read-temps",restrict`) and verify pinned SSH host-key fingerprints in **Settings**.
