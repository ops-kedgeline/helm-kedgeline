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
USER node
# Not through npm, so that the stop signal reaches the server.
CMD ["node", "src/index.ts"]
