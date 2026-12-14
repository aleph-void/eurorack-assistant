# Build the Vue client, then serve it with nginx (which also proxies /api).
# The build output is static files, so it is built on the BUILDER's platform
# even when the image is for another one (a multi-arch publish under QEMU
# would otherwise run the whole Vite build emulated).
FROM --platform=$BUILDPLATFORM node:26-bookworm-slim AS build
WORKDIR /client
COPY client/package.json client/package-lock.json ./
RUN npm ci
COPY client/ ./
RUN npm run build
# One .gz beside every compressible asset, so nginx serves the compressed
# bytes (gzip_static in cache.conf) rather than compressing the same hashed
# file for every request. Fonts are left alone: woff2 is already compressed.
RUN find dist/assets -type f \( -name '*.js' -o -name '*.css' -o -name '*.svg' -o -name '*.wasm' -o -name '*.json' \) \
    -exec gzip -k -9 {} +

FROM nginx:1.31-alpine
COPY nginx/nginx.conf /etc/nginx/conf.d/default.conf
# Included by both vhosts, so it has to be in the image even when the TLS
# override mounts its own template over the config above.
COPY nginx/cache.conf /etc/nginx/snippets/cache.conf
# The policy itself is a `map`, which only exists at the http level: conf.d is
# included there, and survives the TLS override (which replaces default.conf
# alone). The add_header lines that carry it go in snippets/, because they are
# included per location.
COPY nginx/csp.conf /etc/nginx/conf.d/00-csp.conf
# The API upstream (and the resolver, real-IP and scheme settings beside it)
# is rendered from a template at start, so a deployment that is not
# docker-compose.yml can point it elsewhere (docs/railway.md). The defaults
# below are the compose ones. It lands in conf.d, the http level, and so
# survives the TLS override.
COPY nginx/proxy.conf.template /etc/nginx/templates/01-proxy.conf.template
ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1 \
    API_UPSTREAM=server:3000 \
    NGINX_REAL_IP_FROM=127.0.0.1 \
    NGINX_REAL_IP_FROM6=::1 \
    NGINX_FORWARDED_PROTO=\$scheme
COPY nginx/csp-headers.conf /etc/nginx/snippets/csp-headers.conf
COPY --from=build /client/dist /usr/share/nginx/html
