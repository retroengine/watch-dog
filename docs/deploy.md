# Deploying Watchdog

How Watchdog goes live on one server (section M12). This file covers setting it up once; [runbook.md](runbook.md) covers what to do when something breaks. ADR [0015](decisions/0015-single-vps-with-caddy.md) explains why it's built this way.

```text
internet ──443/80──▶ caddy (web image: static site + TLS) ──edge──▶ api ──api_db──▶ postgres
                                                     worker ──worker_db──▶ postgres
                                                     worker ──probe──▶ internet (checks)
```

- **Images** are built by CI on every push to `main` and tagged with the commit SHA: `ghcr.io/retroengine/watchdog-{web,api,worker}:<sha>`.
- **`compose.prod.yaml`** runs them on the server. PostgreSQL sits on two internal networks, so it has no route out and no published port, and the worker never shares a network with Caddy or the API.
- **`deploy/deploy.sh`** runs one deploy: pull, migrate, start, check `/api/ready`. The CI `deploy` job runs it over SSH after you approve.

## Try it locally first

`deploy/try-local.sh up` builds the three images and runs `compose.prod.yaml` on your machine:

- the site is at https://localhost:8443 (accept Caddy's local certificate);
- email goes to Mailpit at http://127.0.0.1:18025;
- it ends by running the smoke test.

`deploy/try-local.sh down` removes everything again. Throwaway secrets live in `~/.cache/watchdog-try-local`.

## 1. The server

- **Size and place:** a VPS in India (Bangalore or Mumbai), so "checked from India" is true. Start with 2 vCPU, 4 GB RAM and 80 GB disk, then size it from M14's numbers.
- **OS:** the current Ubuntu LTS.

As root, once:

```bash
# Its password is only for sudo: SSH below takes keys only. Without one, sudo can never succeed, and with
# root login off you'd be locked out of root.
adduser --gecos '' deploy && usermod -aG sudo deploy
mkdir -p /home/deploy/.ssh && cp ~/.ssh/authorized_keys /home/deploy/.ssh/ && chown -R deploy: /home/deploy/.ssh
# SSH keys only, no root login
sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/; s/^#\?PermitRootLogin .*/PermitRootLogin no/' /etc/ssh/sshd_config
systemctl reload ssh
apt update && apt install -y unattended-upgrades ufw iptables-persistent rclone age
ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp && ufw enable
# Docker from Docker's own repository: https://docs.docker.com/engine/install/ubuntu/
usermod -aG docker deploy
# Second layer behind the SSRF guard: nothing in a container may reach the cloud metadata service.
iptables -I DOCKER-USER -d 169.254.169.254 -j DROP && netfilter-persistent save
mkdir -p /srv/watchdog && chown deploy: /srv/watchdog
```

Membership of the `docker` group is as good as root, so the CI deploy key is too. Keep it only in the `production` environment's secrets, and rotate it as the runbook says.

Docker's published ports skip `ufw`, so only 80 and 443 are ever published (by Caddy). Never publish the database port, not even "for a minute". Scanners find it within hours (section 16.11).

## 2. DNS and email

- **Site:** an `A` record (and an `AAAA` record if the server has IPv6) for your domain, pointing at the server. Caddy gets the certificate on first start.
- **Email:** use a transactional provider, with one sending subdomain for account email (`mail.`) and one for alerts (`notify.`). For each subdomain, add the provider's:
  - SPF include;
  - DKIM records;
  - a DMARC record: `_dmarc` TXT `v=DMARC1; p=none; rua=mailto:you@yourdomain`. Move it to `p=quarantine` once the reports look clean.
- **Test before launch:** send a test to a deliverability checker and check it lands in an inbox.
- **`SMTP_URL`** must be `smtps://…:465`, or `smtp://…:587?requireTLS=true`. Production refuses plain SMTP, because STARTTLS can be stripped on the way and password-reset links read.

## 3. Secrets on the server

In `/srv/watchdog`, as `deploy`, create two files, both `chmod 600`. They exist only on the server.

- **`.env.postgres`:** `POSTGRES_USER=watchdog`, `POSTGRES_DB=watchdog`, `POSTGRES_PASSWORD=<openssl rand -hex 24>`.
- **`.env.production`:** start from `.env.example` and change these:

| Variable                                                               | Production value                                                                                       |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `NODE_ENV`                                                             | `production` (the images refuse anything else)                                                         |
| `SITE_DOMAIN`, `ACME_EMAIL`                                            | your domain, and the email Let's Encrypt writes to (read by Caddy)                                     |
| `APP_URL`, `BETTER_AUTH_URL`                                           | `https://<your domain>`                                                                                |
| `DATABASE_URL`                                                         | `postgres://watchdog:<the password above>@postgres:5432/watchdog`                                      |
| `BETTER_AUTH_SECRET`, `SIGNING_SECRET`                                 | `openssl rand -base64 32` each                                                                         |
| `ENCRYPTION_KEYS`, `ENCRYPTION_KEY_CURRENT`                            | `v1:<openssl rand -base64 32>` and `v1`                                                                |
| `SMTP_URL`, `EMAIL_FROM_ACCOUNT`, `EMAIL_FROM_ALERTS`, `CONTACT_INBOX` | your provider and sending addresses                                                                    |
| `ALLOW_PRIVATE_TARGETS`                                                | `false` (the app refuses to start otherwise)                                                           |
| `FAKE_PROVIDERS_URL`                                                   | empty                                                                                                  |
| `CANARY_URLS`                                                          | two or three reliable sites on different networks. Empty turns off the health gate (section M6 step 7) |
| `EXTERNAL_HEARTBEAT_URL`                                               | your dead man's switch ping URL (section 4 below)                                                      |
| `PROBE_USER_AGENT`                                                     | `WatchdogBot/1.0 (+https://<your domain>/bot)`                                                         |
| `BLOCKED_TARGET_HOSTS`                                                 | the server's own public IP: TCP checks (M13) may use any port, so it shouldn't be able to probe itself |
| `METRICS_HOST`                                                         | leave `127.0.0.1` unless you add Prometheus on the server                                              |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`               | browser push: `npx web-push generate-vapid-keys` once, and `mailto:<your address>`. Empty: push is off |
| `RDAP_BOOTSTRAP_URL`                                                   | leave the default (IANA's list of RDAP servers)                                                        |

Put `ENCRYPTION_KEYS`, `BETTER_AUTH_SECRET` and `VAPID_PRIVATE_KEY` in your password manager as well. A new VAPID pair invalidates every browser's push subscription. If they're lost, stored secret headers and channel configs can't be read, even from a backup.

**Images:** if the GHCR packages are private, run `docker login ghcr.io -u <github user>` once on the server, with a token that can only read packages.

## 4. GitHub and the outside watchers

Repository **variables**:

- `SITE_URL` (`https://<your domain>`);
- `STATUS_SLUG` (your own status page, once it exists);
- `BOT_IPS` (the server's public IPs, comma-separated; shown on `/bot`);
- `DEPLOY_HOST` and `DEPLOY_USER` (`deploy`).

Setting `DEPLOY_HOST` turns the deploy job on.

Repository **secrets**:

- `DEPLOY_SSH_KEY`: a new key used only for deploys, whose public half is in `deploy`'s `authorized_keys`;
- `DEPLOY_KNOWN_HOSTS`: the output of `ssh-keyscan <host>`.

**Environment** `production`: add yourself as a required reviewer. Every deploy then waits for your click.

Outside watchers, which alert you even when the whole server is gone:

- a heartbeat check (for example Healthchecks.io) for `EXTERNAL_HEARTBEAT_URL`, with a 2-minute grace period;
- a second heartbeat check for backups (`BACKUP_PING_URL`, a 1-day period);
- an external uptime check on `/` and `/api/ready`.

## 5. First deploy

1. Merge to `main`, wait for the images, then approve the `deploy` job. Or deploy by hand: copy `compose.prod.yaml` and `deploy/*.sh` to `/srv/watchdog`, then run `TAG=<sha> ./deploy.sh`.
2. Make yourself admin: `docker compose -f compose.prod.yaml --env-file .env.production run --rm api node apps/api/dist/make-admin.js you@yourdomain` (with `TAG` set).
3. Smoke test from your machine: `SMOKE_EMAIL=you+smoke@yourdomain deploy/smoke.sh https://<your domain>`. Then check that inbox.

**Rolling back** is deploying an older SHA: `TAG=<previous sha> ./deploy.sh`. `deploys.log` lists what ran. This only works because migrations keep the previous release working. Add things first, and remove old columns in a later release (section M12 step 8).

## 6. Backups

- On **your machine**, run `age-keygen -o watchdog-backup.txt`. Keep that file in your password manager. Only its public key (`age1…`) goes on the server.
- At the storage provider, create the bucket with no public access, and turn on **versioning (or object lock) with a 30-day lifecycle rule** for old versions. The server's credentials can delete files, because retention does that, so someone who takes over the server could otherwise wipe every backup. With versioning, a deletion only hides the file for 30 days. Give the server a key that is limited to this one bucket.
- On the server, as `deploy`, run `rclone config` to add that bucket as a remote.
- Add the nightly job to `crontab -e`:

```text
15 2 * * * BACKUP_REMOTE=<remote>:watchdog-backups BACKUP_AGE_RECIPIENT=age1… BACKUP_PING_URL=https://… /srv/watchdog/backup.sh >> /srv/watchdog/backup.log 2>&1
```

It keeps 7 daily and 4 weekly copies. Run it once by hand, then do the first restore drill (runbook: [Restoring from backup](runbook.md#restoring-from-backup)).

## 7. Launch checklist

- [ ] `ALLOW_PRIVATE_TARGETS` is false (the app refuses to start otherwise).
- [ ] Free plan limits are conservative (20 monitors, 5 minutes) until M14's numbers say otherwise.
- [ ] The legal pages, the bot page (with `BOT_IPS`) and the contact form are live.
- [ ] SPF, DKIM and DMARC pass, and test emails land in the inbox.
- [ ] Backups run, and one restore has been tested.
- [ ] The external uptime checks and the dead man's switch alert you.
- [ ] Your admin account exists, and a test user has been disabled and re-enabled.
- [ ] Watchdog's own public status page is published, built with its own status page feature.
- [ ] The site serves over HTTPS with an A grade on a security-headers check.
