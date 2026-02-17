# Build stage
FROM node:20-alpine AS builder

WORKDIR /build

# Copy and build shared contracts first
COPY frameforge-shared-contracts/package*.json ./frameforge-shared-contracts/
COPY frameforge-shared-contracts/tsconfig.json ./frameforge-shared-contracts/
COPY frameforge-shared-contracts/src ./frameforge-shared-contracts/src/

WORKDIR /build/frameforge-shared-contracts
RUN npm install && npm run build

# Copy notification-service files
WORKDIR /build/frameforge-notification-service
COPY frameforge-notification-service/package*.json ./
COPY frameforge-notification-service/tsconfig.json ./
RUN npm install

COPY frameforge-notification-service/src ./src/
RUN npm run build

# Production stage
FROM node:20-alpine

RUN apk add --no-cache tini

WORKDIR /app

# Copy built shared contracts
COPY --from=builder /build/frameforge-shared-contracts/package*.json ./frameforge-shared-contracts/
COPY --from=builder /build/frameforge-shared-contracts/dist ./frameforge-shared-contracts/dist/
COPY --from=builder /build/frameforge-shared-contracts/node_modules ./frameforge-shared-contracts/node_modules/

# Set up notification-service directory
WORKDIR /app/frameforge-notification-service
COPY frameforge-notification-service/package*.json ./
RUN npm install --only=production && \
    npm cache clean --force

COPY --from=builder /build/frameforge-notification-service/dist ./dist

RUN addgroup -g 1001 -S nodejs && \
    adduser -S nodejs -u 1001

USER nodejs

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "process.exit(0)"

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/index.js"]
