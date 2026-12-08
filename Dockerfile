# Pitch Tracker is a static site: Node is only needed to build it. What ships is
# nginx plus the built files (see the Docker section of the readme).
#
# Kept to instructions the classic builder understands too (no BuildKit-only
# features such as RUN --mount), so it builds whether or not buildx is installed.

# ---- deps: node_modules, cached until the lockfile changes -------------------
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ---- dev: Vite dev server with hot reload (compose profile "dev") ------------
# The source is bind-mounted over /app at run time; only node_modules lives here.
FROM deps AS dev
EXPOSE 5173
CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0"]

# ---- build: type-check and bundle to /app/dist -------------------------------
FROM deps AS build
COPY . .
RUN npm run build

# ---- runtime: nginx serving the static files, as a non-root user -------------
FROM nginxinc/nginx-unprivileged:stable-alpine AS runtime
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q --spider http://127.0.0.1:8080/ || exit 1
