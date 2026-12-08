import { FastifyInstance } from "fastify";
import rateLimit from "@fastify/rate-limit";
import { count, eq, and, isNull, sql, desc } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { db } from "./db";
import { links, clicks } from "./db/schema";
import { redis } from "./db/redis";
import { optionalAuth, requireAuth } from "./guards";
import "dotenv/config";

const RESERVED_CODES = new Set(["health"]);

const shortenSchema = {
  body: {
    type: "object",
    required: ["url"],
    properties: {
      url: { type: "string", minLength: 1 },
      customCode: {
        type: "string",
        pattern: "^[a-zA-Z0-9_-]{3,20}$",
      },
    },
    additionalProperties: false,
  },
};

function generateCode(byteLength = 4): string {
  return randomBytes(byteLength).toString("base64url");
}

export function getPgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const e = err as { code?: string; cause?: { code?: string } };
  return e.code ?? e.cause?.code;
}

class CustomCodeInUseError extends Error {
  constructor() {
    super("Custom code is already in use");
    this.name = "CustomCodeInUseError";
  }
}

async function isLinkAlreadyExists(originalUrl: string): Promise<boolean> {
  return db
    .select()
    .from(links)
    .where(eq(links.originalUrl, originalUrl))
    .limit(1)
    .then((result) => result.length > 0);
}

async function createShortLink(
  originalUrl: string,
  customCode: string | undefined,
  userId: number | null,
  maxRetries = 5,
) {
  const owner =
    userId === null ? isNull(links.userId) : eq(links.userId, userId);

  const [existing] = await db
    .select()
    .from(links)
    .where(and(eq(links.originalUrl, originalUrl), owner))
    .limit(1);
  if (existing) return existing;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const code = customCode || generateCode(4);
    try {
      const [inserted] = await db
        .insert(links)
        .values({ code, originalUrl, userId })
        .returning();
      return inserted;
    } catch (err) {
      if (getPgErrorCode(err) === "23505") {
        if (customCode) throw new CustomCodeInUseError();
        continue; // random code collided, try another
      }
      throw err;
    }
  }

  throw new Error("Failed to generate a unique short code after max retries");
}

function buildShortUrl(code: string): string {
  const rawBase =
    process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`;
  const normalizedBase = rawBase.endsWith("/") ? rawBase : `${rawBase}/`;
  return new URL(code, normalizedBase).toString();
}

function parseCachedLink(value: string): { id: number; url: string } | null {
  try {
    const parsed = JSON.parse(value) as { id?: unknown; url?: unknown };
    if (typeof parsed.id === "number" && typeof parsed.url === "string") {
      return { id: parsed.id, url: parsed.url };
    }
  } catch {
    // The cached value may be a legacy plain URL.
  }
  return null;
}

export default function routes(fastify: FastifyInstance) {
  // Register the plugin on this Fastify instance before defining routes.
  fastify.register(rateLimit, {
    global: false,
    redis,
  });

  fastify.get("/health", async () => ({ status: "ok" }));

  fastify.get("/", async () => ({
    name: "URL shortener API",
    endpoints: [
      "POST /shorten",
      "GET /:code",
      "GET /:code/stats",
      "POST /auth/register",
      "POST /auth/login",
      "GET /me/links",
    ],
  }));

  fastify.post(
    "/shorten",
    {
      schema: shortenSchema,
      preHandler: optionalAuth,
      config: {
        rateLimit: {
          max: 20, // max requests per window
          timeWindow: "1 minute",
          keyGenerator: (request) => `rate:shorten:${request.ip}`,
        },
      },
    },
    async (request, reply) => {
      const { url, customCode } = request.body as {
        url: string;
        customCode: string | undefined;
      };

      if (customCode && RESERVED_CODES.has(customCode)) {
        return reply.code(400).send({ error: "That code is reserved" });
      }

      // Check if url is valid
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(url);
        if (!["http:", "https:"].includes(parsedUrl.protocol)) {
          return reply
            .code(400)
            .send({ error: "Only http and https URLs are allowed" });
        }
      } catch {
        return reply.code(400).send({ error: "Invalid URL" });
      }

      try {
        let userId: number | null = null;
        if (
          typeof request.user === "object" &&
          request.user !== null &&
          "sub" in request.user
        ) {
          const sub = (request.user as { sub?: unknown }).sub;
          if (typeof sub === "string" || typeof sub === "number") {
            const parsedUserId = Number(sub);
            if (Number.isFinite(parsedUserId)) {
              userId = parsedUserId;
            }
          }
        }

        const link = await createShortLink(url, customCode, userId);
        const shortUrl = buildShortUrl(link.code);
        return reply.code(201).send({
          code: link.code,
          shortUrl,
        });
      } catch (err) {
        if (err instanceof CustomCodeInUseError) {
          return reply.code(409).send({ error: err.message });
        }
        throw err;
      }
    },
  );

  fastify.get("/:code", async (request, reply) => {
    const { code } = request.params as { code: string };

    const cacheKey = `url:${code}`;
    let originalUrl: string | null = null;
    let urlId: number | null = null;

    try {
      const cachedValue = await redis.get(cacheKey);
      if (cachedValue !== null) {
        const cachedLink = parseCachedLink(cachedValue);
        if (cachedLink) {
          originalUrl = cachedLink.url;
          urlId = cachedLink.id;
          console.log(
            `Cache hit for code: ${code}, redirecting to ${originalUrl}`,
          );
        } else {
          // Support entries cached by the previous plain-string format.
          originalUrl = cachedValue;
        }
      }
    } catch (err) {
      // If Redis is unreachable or times out, don't fail the redirect—fall back to Postgres
      request.log.warn(
        { err, cacheKey },
        "Redis GET failed, falling back to DB",
      );
    }

    if (originalUrl === null) {
      console.log(`Cache miss for code: ${code}, fetching from DB`);
      // Fetch url from db
      const link = await db
        .select()
        .from(links)
        .where(eq(links.code, code))
        .limit(1);

      if (link.length === 0) {
        return reply.code(404).send({ error: "Link not found" });
      }

      originalUrl = link[0].originalUrl;
      urlId = link[0].id;

      // Cache the URL in Redis for 1 hour (3600 seconds) on a cache miss
      try {
        await redis.set(
          cacheKey,
          JSON.stringify({ id: link[0].id, url: link[0].originalUrl }),
          "EX",
          3600,
        );
      } catch (err) {
        request.log.warn(
          { err, cacheKey },
          "Redis SET failed, continuing redirect",
        );
      }
    } else if (urlId === null) {
      // Legacy cache entry: fetch only the link ID from Postgres.
      const link = await db
        .select({ id: links.id })
        .from(links)
        .where(eq(links.code, code))
        .limit(1);
      urlId = link[0]?.id ?? null;
      if (urlId === null) {
        return reply.code(404).send({ error: "Link not found" });
      }
      console.log(`Cache hit for code: ${code}, redirecting to ${originalUrl}`);
    }
    if (urlId === null || originalUrl === null) {
      return reply.code(404).send({ error: "Link not found" });
    }
    void db
      .insert(clicks)
      .values({ urlId: urlId, referrer: request.headers.referer ?? null })
      .catch((err) => request.log.error(err, "click insert failed"));

    // Redirect to original url
    return reply.redirect(originalUrl);
  });

  fastify.get(
    "/:code/stats",
    { preHandler: optionalAuth },
    async (request, reply) => {
      const { code } = request.params as { code: string };

      const link = await db
        .select()
        .from(links)
        .where(eq(links.code, code))
        .limit(1);

      if (link.length === 0) {
        return reply.code(404).send({ error: "Link not found" });
      }

      const ownerId = link[0].userId;
      if (ownerId !== null) {
        if (!request.user)
          return reply.code(401).send({ error: "Unauthorized" });
        if (Number(request.user.sub) !== ownerId) {
          return reply.code(403).send({ error: "Forbidden" });
        }
      }

      const day = sql<string>`to_char(${clicks.clickedAt} at time zone 'UTC', 'YYYY-MM-DD')`;

      const perDay = await db
        .select({ day, clicks: count() })
        .from(clicks)
        .where(eq(clicks.urlId, link[0].id))
        .groupBy(day)
        .orderBy(day);

      return reply.send({
        code: link[0].code,
        originalUrl: link[0].originalUrl,
        clicks: perDay.reduce((sum, row) => sum + row.clicks, 0),
        perDay,
      });
    },
  );

  fastify.get(
    "/me/links",
    {
      preHandler: requireAuth,
      schema: {
        querystring: {
          type: "object",
          properties: {
            limit: { type: "integer", minimum: 1, maximum: 100, default: 50 },
            offset: { type: "integer", minimum: 0, default: 0 },
          },
        },
      },
    },
    async (request, reply) => {
      const userId = Number(request.user.sub);
      const { limit, offset } = request.query as {
        limit: number;
        offset: number;
      };

      const rows = await db
        .select({
          code: links.code,
          originalUrl: links.originalUrl,
          createdAt: links.createdAt,
          clicks: count(clicks.id),
        })
        .from(links)
        .leftJoin(clicks, eq(clicks.urlId, links.id))
        .where(eq(links.userId, userId))
        .groupBy(links.id)
        .orderBy(desc(links.createdAt), desc(links.id))
        .limit(limit)
        .offset(offset);

      return reply.send(
        rows.map((row) => ({ ...row, shortUrl: buildShortUrl(row.code) })),
      );
    },
  );
}
