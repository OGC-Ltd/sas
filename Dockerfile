# Build the web app, then run the API with only its runtime dependency (express).
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY vite.config.ts ./
COPY shared ./shared
COPY web ./web
RUN npm run build

FROM node:22-alpine
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3100 \
    DB_FILE=/data/sas-shipments.db \
    FILES_DIR=/data/files
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
# Node 22.18+ runs the server's TypeScript as is (type stripping), so there is no compile step.
COPY server ./server
COPY shared ./shared
COPY --from=build /app/dist ./dist
# The database and uploaded files live on the /data volume so they survive redeploys.
RUN mkdir -p /data/files && chown -R node:node /data
USER node
VOLUME /data
EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3100/api/health || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.ts"]
