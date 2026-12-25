# syntax=docker/dockerfile:1
# Forge Assets service. `dev` runs pnpm, tests and type checks; `runtime` is what compose starts.
FROM node:24-bookworm-slim AS dev
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@12.30.1 && npm cache clean --force
WORKDIR /app

FROM dev AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
COPY ui-src ./ui-src
RUN pnpm build && pnpm prune --prod

FROM node:24-bookworm-slim AS runtime
ARG UID=1000
ARG GID=1000
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY ui ./ui
COPY --from=build /app/dist/ui/viewer.js ./ui/viewer.js
USER ${UID}:${GID}
ENV NODE_ENV=production
CMD ["node", "dist/main.js"]
