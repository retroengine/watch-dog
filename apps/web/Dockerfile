# Section M12 step 2: the static site inside Caddy, which also proxies the API (see Caddyfile).
# Build from the repository root: docker build -f apps/web/Dockerfile --build-arg VITE_SITE_URL=https://… .
FROM node:24-slim AS build
WORKDIR /repo
COPY package.json ./
RUN npm install -g "$(node -p 'require("./package.json").packageManager')"
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
COPY . .
# Public build-time settings, baked into the HTML and JavaScript (never a secret, section 16.9).
ARG VITE_SITE_URL
ARG VITE_STATUS_SLUG
ARG VITE_BOT_IPS
RUN pnpm install --offline --frozen-lockfile --filter "@watchdog/web..." \
  && pnpm --filter @watchdog/web build \
  && pnpm --filter @watchdog/web check:prerender

FROM caddy:2.11
COPY --from=build /repo/apps/web/build/client /srv/web
COPY Caddyfile /etc/caddy/Caddyfile
