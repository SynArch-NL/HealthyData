# The reference image of HD (ADR 0010): the build, started with `node dist/src/main.js` under
# NODE_ENV=production, as the unprivileged user node, without development dependencies, sources or
# fixtures. README, "Running HD outside the development stack".

# The sources and every dependency: compiles HD and checks that the build carries the decorator
# metadata the ValidationPipe needs. The development stack runs its tools from this stage
# (`target: build`): the seed and the database half of the TLS smoke test.
FROM node:22-bookworm-slim AS build

WORKDIR /app

ENV NPM_CONFIG_UPDATE_NOTIFIER=false

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build && npm run check:build

# The production dependencies only. A development dependency that a production package declares
# as an optional peer (`typescript`, of @nestjs/swagger) is marked devOptional in the lock, and only
# omitting the optional packages as well removes it. The one optional production package,
# pg-cloudflare, is loaded by pg only in Cloudflare Workers.
FROM build AS production-dependencies

RUN npm prune --omit=dev --omit=optional

FROM node:22-bookworm-slim

WORKDIR /app

ENV NODE_ENV=production
ENV NPM_CONFIG_UPDATE_NOTIFIER=false

# Owned by root, so the user that runs HD can read them and not change them.
COPY --from=production-dependencies /app/package.json /app/package-lock.json ./
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist/src ./dist/src

# uid:gid 1000:1000 in the Node images. It reads the key files of its certificates, so their
# sidecars hand them to this user (CERT_OWNER).
USER node

EXPOSE 3000

# Node is the container's first process, so Docker's stop signal reaches HD, which closes its
# listener and its connection pools (enableShutdownHooks) and exits.
CMD ["node", "dist/src/main.js"]
