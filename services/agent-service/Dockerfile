# 生产构建（monorepo，从仓库根 build：docker build -f services/agent-service/Dockerfile .）
FROM node:20-slim AS build
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@11.15.1 --activate
COPY package.json pnpm-workspace.yaml ./
COPY services/gateway/package.json services/gateway/
COPY services/agent-service/package.json services/agent-service/
COPY services/auth-service/package.json services/auth-service/
COPY packages/shared-types/package.json packages/shared-types/
RUN pnpm install --frozen-lockfile
COPY services/agent-service services/agent-service
COPY packages/shared-types packages/shared-types
RUN pnpm --filter @waw/agent-service build

FROM node:20-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /repo/node_modules ./node_modules
COPY --from=build /repo/services/agent-service/node_modules ./service_modules
COPY --from=build /repo/services/agent-service/dist ./dist
EXPOSE 3001
CMD ["node", "dist/main.js"]