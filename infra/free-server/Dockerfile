# The API and the worker (one image, two commands). Build from the repository root:
#   docker build -f infra/free-server/Dockerfile -t saqrih-api .
FROM node:22-bookworm-slim
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm turbo run build --filter=@saqrih/api --filter=@saqrih/worker \
 && pnpm store prune
ENV NODE_ENV=production
USER node
CMD ["node", "apps/api/dist/main.js"]
