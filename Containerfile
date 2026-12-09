# Build stage: bundle the web client and the API server.
FROM docker.io/library/node:26-alpine@sha256:0b8e30cad39525bc7475b098af04fae90f37a981945a51bc129288087ec9129f AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY index.html tsconfig.json vite.config.ts vite.server.config.ts threat_model.schema.json ./
COPY public ./public
COPY shared ./shared
COPY server ./server
COPY src ./src
RUN npm run build && npm prune --omit=dev

# Runtime stage: production dependencies and build output only.
FROM docker.io/library/node:26-alpine@sha256:0b8e30cad39525bc7475b098af04fae90f37a981945a51bc129288087ec9129f
ENV NODE_ENV=production \
    DATA_DIR=/data \
    WEB_ROOT=/app/dist/web \
    PORT=8080
WORKDIR /app
COPY --from=build --chown=10001:10001 /src/node_modules ./node_modules
COPY --from=build --chown=10001:10001 /src/dist ./dist
COPY --chown=10001:10001 package.json ./
RUN mkdir -p /data && chown 10001:10001 /data
USER 10001:10001
VOLUME /data
EXPOSE 8080
CMD ["node", "dist/server/main.js"]
