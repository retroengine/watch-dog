# Section M12 step 2. Build from the repository root: docker build -f apps/worker/Dockerfile .
FROM node:24-slim AS base
WORKDIR /repo
COPY package.json ./
# The pnpm version the repository pins ("packageManager"), so the lockfile is read exactly as in CI.
RUN npm install -g "$(node -p 'require("./package.json").packageManager')"
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
# Downloads depend only on the lockfile, so this layer stays cached until a dependency changes.
RUN pnpm fetch

FROM base AS build
COPY . .
# `deploy` copies the package with only its production dependencies (the ones the bundle leaves external;
# workspace packages are already inside dist/), not the whole workspace's.
RUN pnpm install --offline --frozen-lockfile --filter "@watchdog/worker..." \
  && pnpm --filter @watchdog/worker build \
  && pnpm --filter @watchdog/worker deploy --prod /out

FROM node:24-slim
# WATCHDOG_IMAGE makes the worker refuse any NODE_ENV but production (development relaxes the SSRF guard).
ENV NODE_ENV=production WATCHDOG_IMAGE=1
WORKDIR /repo
COPY --from=build /out/package.json ./apps/worker/package.json
COPY --from=build /out/node_modules ./apps/worker/node_modules
COPY --from=build /out/dist ./apps/worker/dist
USER node
# On SIGTERM the engine stops claiming and finishes running checks; compose.prod.yaml allows 40 s.
CMD ["node", "--enable-source-maps", "apps/worker/dist/main.js"]
