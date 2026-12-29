# Build from the repo root, because shared/ and mcp/ are needed: docker build -f server/Dockerfile .
FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev
COPY mcp/package.json mcp/package-lock.json /app/mcp/
RUN npm ci --omit=dev --prefix /app/mcp
COPY shared /app/shared
COPY mcp/src /app/mcp/src
COPY server/src ./src
ENV HELM_DATA_DIR=/data
# A new Fly.io volume belongs to root. Hand it over, then go on as an ordinary user.
# "exec", and not through npm, so that the stop signal reaches the server.
CMD ["sh", "-c", "mkdir -p $HELM_DATA_DIR && chown node:node $HELM_DATA_DIR && exec setpriv --reuid=node --regid=node --init-groups node src/index.ts"]
