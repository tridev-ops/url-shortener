![CI](https://github.com/tridev-ops/url-shortener/actions/workflows/ci.yml/badge.svg)
```markdown
# URL Shortener

A URL shortener built with Fastify, PostgreSQL, Drizzle ORM, and Redis.

## Features

- Create generated or custom short codes
- Redirect short links
- Track and expose click counts
- Redis caching with PostgreSQL fallback
- Redis-backed rate limiting

## Requirements

- Node.js
- pnpm
- Docker with Docker Compose

## Setup

1. Install dependencies:

```bash
pnpm install
```

2. Start the local PostgreSQL and Redis containers:

```bash
docker compose up -d
```

3. Configure `.env`:

```env
PORT=3000
APP_URL=http://localhost:3000
DATABASE_URL=postgresql://app:app@localhost:5433/shortener
REDIS_URL=redis://localhost:6379
```

- `DATABASE_URL` is required.
- `REDIS_URL` is required.
- `APP_URL` controls generated short URLs and defaults to `http://localhost:<PORT>`.

For Neon, use its pooled connection string for the app's `DATABASE_URL`. For schema operations, add `MIGRATION_DATABASE_URL` with the direct (non-pooled) connection string from the Neon dashboard. Then push the current schema with:

```bash
pnpm db:push
```

Review Drizzle's proposed changes before confirming. For ongoing, reviewed schema changes, prefer generating and applying committed migrations as described below.

4. Apply the committed database migrations:

```bash
pnpm exec drizzle-kit migrate
```

When the schema changes, generate a migration, review and commit the files in `drizzle/`, then apply it with `pnpm exec drizzle-kit migrate`:

```bash
pnpm exec drizzle-kit generate
pnpm exec drizzle-kit migrate
```

5. Start the server:

```bash
pnpm start
```

The server listens on `http://localhost:3000` by default.

## Tests

Set `DATABASE_URL` in `.env.test` to a test database and `REDIS_URL` to a dedicated test Redis database (CI uses database 1), then run `pnpm test`. Vitest applies the committed Drizzle migrations before running tests and runs test files serially because they share these databases. Link tests clear the selected Redis database between cases. Existing environment variables take precedence, as they do in CI.

## API

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/` | Health-style greeting |
| `POST` | `/shorten` | Create or reuse a short URL |
| `GET` | `/:code` | Redirect to the original URL |
| `GET` | `/:code/stats` | Get link details and click count |

### Create a short URL

```bash
curl -X POST http://localhost:3000/shorten \
  -H "Content-Type: application/json" \
  -d '{"url":"https://example.com"}'
```

Response:

```json
{
  "code": "Ab12Cd",
  "shortUrl": "http://localhost:3000/Ab12Cd"
}
```

Custom codes are optional:

```json
{
  "url": "https://example.com",
  "customCode": "example"
}
```

Custom codes must contain 3–20 alphanumeric, underscore, or hyphen characters.

The `/shorten` endpoint is limited to 20 requests per minute per IP. Existing original URLs reuse their existing short code.

### Redirect

```bash
curl -i http://localhost:3000/Ab12Cd
```

Redirect URLs are cached in Redis for one hour. Redis cache failures fall back to PostgreSQL. Successful redirects increment the click count.

### Statistics

```bash
curl http://localhost:3000/Ab12Cd/stats
```

Response:

```json
{
  "code": "Ab12Cd",
  "originalUrl": "https://example.com",
  "clicks": 42
}
```

## Response Codes

- `201` — Short URL created
- `400` — Invalid URL or unsupported protocol
- `404` — Short code not found
- `409` — Custom code already in use
- `429` — Rate limit exceeded
