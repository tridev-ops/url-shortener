FROM node:22-slim

WORKDIR /app
RUN corepack enable

# Install dependencies first. Docker caches this step, so rebuilds are fast
# when only your code changed. The * files are copied only if they exist.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml* .npmrc* ./
RUN pnpm install --frozen-lockfile

COPY . .

ENV NODE_ENV=production

# Apply any new migrations, then start the API
CMD ["sh", "-c", "pnpm exec drizzle-kit migrate && pnpm start"]