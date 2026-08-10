# 生产构建（前端，从仓库根 build：docker build -f web/Dockerfile .）
FROM node:20-slim AS build
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@11.15.1 --activate
COPY package.json pnpm-workspace.yaml ./
COPY web/package.json web/
COPY packages/shared-types/package.json packages/shared-types/
RUN pnpm install --frozen-lockfile
COPY web web
COPY packages/shared-types packages/shared-types
RUN pnpm --filter @waw/web build

FROM nginx:alpine
COPY --from=build /repo/web/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]