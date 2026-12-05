import { FastifyInstance } from 'fastify'
import rateLimit from "@fastify/rate-limit";
import { count, eq, sql } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import Redis from 'ioredis'
import { db } from "./db"
import { links, clicks } from './db/schema'
import 'dotenv/config'

const redisUrl = process.env.REDIS_URL;
if (!redisUrl) {
    throw new Error("REDIS_URL is not configured");
}
const redis = new Redis(redisUrl);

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

function getPgErrorCode(err: unknown): string | undefined {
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
    return db.select().from(links).where(eq(links.originalUrl, originalUrl)).limit(1).then(result => result.length > 0);
}

async function createShortLink(originalUrl: string, customCode: string | undefined, maxRetries = 5) {
    for (let attempt = 0; attempt < maxRetries; attempt++) {
        const code = customCode || generateCode(4);

        try {
            // Check if the original URL already exists in the database
            const exists = await isLinkAlreadyExists(originalUrl);
            if (exists) {
                // Fetch the existing link
                const [existingLink] = await db.select().from(links).where(eq(links.originalUrl, originalUrl)).limit(1);
                return existingLink;
            }

            const [inserted] = await db
                .insert(links)
                .values({ code, originalUrl })
                .returning();

            return inserted;
        } catch (err) {
            if (customCode && getPgErrorCode(err) === "23505") {
                throw new CustomCodeInUseError();
            }

            if (getPgErrorCode(err) === "23505") {
                continue; // Collision on `code` — generate a new one and retry
            }

            throw err; // Any other error (connection, syntax, etc.) should fail immediately
        }
    }

    throw new Error("Failed to generate a unique short code after max retries");
}

function buildShortUrl(code: string): string {
    const rawBase = process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`;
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

    fastify.post("/shorten", {
        schema: shortenSchema, config: {
            rateLimit: {
                max: 20, // max requests per window
                timeWindow: "1 minute",
                keyGenerator: (request) => `rate:shorten:${request.ip}`,
            },
        },
    }, async (request, reply) => {
        const { url, customCode } = request.body as { url: string; customCode: string | undefined };

        // Check if url is valid
        let parsedUrl: URL;
        try {
            parsedUrl = new URL(url);
            if (!["http:", "https:"].includes(parsedUrl.protocol)) {
                return reply.code(400).send({ error: "Only http and https URLs are allowed" });
            }
        } catch {
            return reply.code(400).send({ error: "Invalid URL" });
        }

        try {
            const link = await createShortLink(url, customCode);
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
    });

    fastify.get("/:code", async (request, reply) => {
        const { code } = request.params as { code: string }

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
                    console.log(`Cache hit for code: ${code}, redirecting to ${originalUrl}`);
                } else {
                    // Support entries cached by the previous plain-string format.
                    originalUrl = cachedValue;
                }
            }
        } catch (err) {
            // If Redis is unreachable or times out, don't fail the redirect—fall back to Postgres
            request.log.warn({ err, cacheKey }, "Redis GET failed, falling back to DB");
        }

        if (originalUrl === null) {
            console.log(`Cache miss for code: ${code}, fetching from DB`);
            // Fetch url from db
            const link = await db.select().from(links).where(eq(links.code, code)).limit(1)

            if (link.length === 0) {
                return reply.code(404).send({ error: 'Link not found' })
            }

            originalUrl = link[0].originalUrl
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
                request.log.warn({ err, cacheKey }, "Redis SET failed, continuing redirect");
            }
        } else if (urlId === null) {
            // Legacy cache entry: fetch only the link ID from Postgres.
            const link = await db.select({ id: links.id })
                .from(links)
                .where(eq(links.code, code))
                .limit(1);
            urlId = link[0]?.id ?? null;
            if (urlId === null) {
                return reply.code(404).send({ error: 'Link not found' })
            }
            console.log(`Cache hit for code: ${code}, redirecting to ${originalUrl}`);
        }
        if (urlId === null || originalUrl === null) {
            return reply.code(404).send({ error: 'Link not found' })
        }
        void db
            .insert(clicks)
            .values({ urlId: urlId, referrer: request.headers.referer ?? null })
            .catch((err) => request.log.error(err, "click insert failed"));

        // Redirect to original url
        return reply.redirect(originalUrl)
    })

    fastify.get("/:code/stats", async (request, reply) => {
        const { code } = request.params as { code: string }

        const link = await db.select().from(links).where(eq(links.code, code)).limit(1)

        if (link.length === 0) {
            return reply.code(404).send({ error: 'Link not found' })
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
    })
}
