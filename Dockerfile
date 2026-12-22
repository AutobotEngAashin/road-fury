FROM node:22-alpine

WORKDIR /app

# Install production runtime dependencies only (includes ws + tsx)
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev

# Copy only the multiplayer server + shared protocol/types
COPY server ./server
COPY src/net/protocol.ts ./src/net/protocol.ts
COPY src/sim/types.ts ./src/sim/types.ts
COPY tsconfig.json ./tsconfig.json

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8080

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/health || exit 1

CMD ["npm", "run", "start"]
