# syntax=docker/dockerfile:1.7
# Pluxum single-process production image (React Router SSR + Hono API + PluxumRuntime).
#   docker build -t pluxum .

ARG NODE_IMAGE=node:24.22.0-bookworm-slim

FROM ${NODE_IMAGE} AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=1
RUN corepack enable
WORKDIR /src/pluxum
COPY . .
# Normalize modes so builds from restrictive-umask checkouts stay readable by `USER node`.
RUN chmod -R a+rX .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
	pnpm install --frozen-lockfile
RUN pnpm run build
# The single-process app's production dependencies and workspace packages only, resolved from the lockfile.
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
	pnpm --config.inject-workspace-packages=true --filter @pluxum/web \
	deploy --prod --ignore-scripts /out/web

FROM ${NODE_IMAGE} AS pluxum
ARG PLUXUM_VERSION=0.0.0
LABEL org.opencontainers.image.source=https://github.com/itzdrli/Pluxum \
	org.opencontainers.image.description="Pluxum forum (single-process React Router SSR + Hono API + PluxumRuntime)" \
	org.opencontainers.image.licenses=AGPL-3.0-only
ENV NODE_ENV=production \
	HOST=0.0.0.0 \
	PORT=3000 \
	PLUXUM_VERSION=${PLUXUM_VERSION} \
	PLUXUM_DATA_DIR=/data \
	FONT_FILES='["/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc"]'
# CA certificates for outbound HTTPS / OIDC, and a CJK font for social card images (see FONT_FILES).
RUN apt-get update \
	&& apt-get install -y --no-install-recommends ca-certificates fonts-wqy-zenhei \
	&& rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /out/web/package.json ./
COPY --from=build /out/web/node_modules ./node_modules
COPY --from=build /src/pluxum/apps/web/build ./build
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
CMD ["node", "./build/server/index.js"]
