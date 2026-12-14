# Deploying on Railway

The app is the same four parts on Railway as under `docker-compose.yml` — a
database, the API server, nginx in front of it, and the YouTube token sidecar —
run from the images `.github/workflows/publish.yml` pushes to GitHub Container
Registry. A Railway TEMPLATE is those four services and their settings, made
once in Railway's template composer; this page is what to type into it.

## What is different from compose

Railway gives a service ONE volume and never shares a volume between
services. Everything below follows from that:

- **One volume for the server, at `/data`.** The eight compose volumes become
  directories of it. Railway mounts it root-owned, so the server runs its
  start script as root (`RAILWAY_RUN_UID=0`), which lays the directories out
  with the image's ownership and drops to `node` before anything else runs
  (`server/scripts/railway-start.sh`). The agent sandbox is unchanged: the
  CLIs still run as `agent`, which cannot read `/data/keys`.
- **nginx does not send panel pictures itself.** It has no volume to send them
  from, so `PANELS_ACCEL_PREFIX` is left unset and the API streams them, as it
  does under the Vite dev proxy.
- **nginx is told where the API is and what is in front of it** through the
  variables in `nginx/proxy.conf.template`. The upstream is re-resolved while
  nginx runs, because a redeployed server comes back at a new address. The
  client address is taken from Railway's `X-Real-IP`, or every user would
  share one rate-limit bucket. The scheme is `https`, because Railway's edge
  terminates TLS.
- **The admin password is printed to the server's deploy log** on the first
  boot, since there is no terminal for `setup.sh` to print it to. It works
  exactly once: the first login asks for a new one. To reset it later, run
  `node scripts/create-admin.js --reset` in the server service (`railway ssh`)
  and read the password off the output.
- **`pg_stat_statements` is not loaded.** Railway's Postgres is its own
  image; nothing in the app needs the extension, which is only there for
  performance audits.

## Before the template: make the images public

The first run of the Publish images workflow creates two packages under the
organization: `eurorack-assistant-server` and `eurorack-assistant-nginx`. Packages in an
organization start out PRIVATE, and Railway pulls without credentials. Set
each one to Public under the organization's Packages → package settings →
Change visibility. Without that, the template fails at the pull.

## The template

Workspace → Templates → New Template. Add four services:

### 1. `Postgres`

Add → Database → PostgreSQL. Keep the name `Postgres`, because the server's
variables refer to it by name.

### 2. `server`

Add → Docker Image → `ghcr.io/aleph-void/eurorack-assistant-server:latest`. Name
it `server`, because nginx refers to it by name.

- **Volume:** right-click → Attach Volume, mount path `/data`.
- **Settings:** start command `tini -- /app/scripts/railway-start.sh`;
  healthcheck path `/api/health`; no public networking.
- **Variables:**

  | Variable | Value |
  |---|---|
  | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
  | `PORT` | `3000` |
  | `RAILWAY_RUN_UID` | `0` |
  | `SECURE_COOKIES` | `1` |
  | `MANUALS_DIR` | `/data/manuals` |
  | `EXPORTS_DIR` | `/data/exports` |
  | `CAPTURES_DIR` | `/data/captures` |
  | `PANELS_DIR` | `/data/panels` |
  | `VIDEOS_DIR` | `/data/videos` |
  | `POT_PROVIDER_URL` | `http://${{potprovider.RAILWAY_PRIVATE_DOMAIN}}:4416` |
  | `RAILWAY_SHM_SIZE_BYTES` | `268435456` (chromium renders product pages) |
  | `ADMIN_EMAIL` | *(optional; left for the deployer to fill)* the first admin's address |
  | `PUBLIC_URL` | `https://${{nginx.RAILWAY_PUBLIC_DOMAIN}}` |
  | `MAIL_FROM` | *(left for the deployer to fill)* a sender address the mail provider has verified |
  | `RESEND_API_KEY` | *(left for the deployer to fill; or another provider's key — see below)* |

  **Mail.** Railway blocks outbound SMTP below its Pro plan, so the admin
  page's SMTP account will not connect. Set one email provider's API key
  instead and mail goes over HTTPS: `RESEND_API_KEY`, `SENDGRID_API_KEY`,
  `POSTMARK_SERVER_TOKEN`, `MAILGUN_API_KEY` + `MAILGUN_DOMAIN`,
  `BREVO_API_KEY` or `MAILERSEND_API_KEY` (`docs/accounts.md` → Mail). Without
  one, address confirmations and password resets are not sent.

  `PORT` is stated because Railway otherwise injects its own, and nginx is
  pointed at 3000. The directory variables match the image's defaults; they
  are written out so the volume layout can be read off the service.

### 3. `nginx`

Add → Docker Image → `ghcr.io/aleph-void/eurorack-assistant-nginx:latest`.

- **Settings:** Public Networking → HTTP, target port `80`. Healthcheck path
  `/`.
- **Variables:**

  | Variable | Value |
  |---|---|
  | `PORT` | `80` |
  | `API_UPSTREAM` | `${{server.RAILWAY_PRIVATE_DOMAIN}}:3000` |
  | `NGINX_REAL_IP_FROM` | `0.0.0.0/0` |
  | `NGINX_REAL_IP_FROM6` | `::/0` |
  | `NGINX_FORWARDED_PROTO` | `https` |

  Trusting `X-Real-IP` from every address is right here and wrong anywhere
  else: nginx on Railway is reached only through Railway's edge, which sets
  the header. Do not copy these values into a deployment that faces the
  internet directly.

### 4. `potprovider`

Add → Docker Image → `brainicism/bgutil-ytdlp-pot-provider:1.3.1`. No
variables, no domain. The tag is pinned to the plugin version in
`server/Dockerfile`; bump the two together. It is optional, because without
it YouTube downloads degrade to a warning rather than failing, but it is what
keeps YouTube serving a datacenter IP.

Then Create Template, and publish it (Templates → the template → Publish) to
get its code and deploy button:

```markdown
[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new/template/<CODE>?utm_medium=integration&utm_source=button&utm_campaign=eurorack-assistant)
```

## After deploying

1. Open the server's deploy log and copy the admin password from the box it is
   printed in.
2. Open the nginx service's public domain, log in as `admin`, and set a new
   password.
3. Connect an LLM account (each user's own; see the LLM provider page), and
   on Admin → Mail press "Send a test mail to me" to prove the provider key
   and sender work.

## Upgrading

Every push to `main` publishes a new `latest`. Redeploy `server` and `nginx`
to pull it; the server applies migrations on start. To stay on a release
instead, pin both images to a version tag (`:1.2.3`), which the workflow
publishes for every `v1.2.3` git tag.

## Projects made before October 2025

Railway's private network was IPv6-only for environments created before
16 October 2025 and is dual-stack after. The server listens on both. nginx's
upstream follows whatever the private DNS answers. If YouTube downloads in an
older environment warn that the token provider is unreachable, the sidecar
is listening on IPv4 alone, and those downloads run without tokens.
