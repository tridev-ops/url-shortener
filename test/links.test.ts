import { beforeEach, afterAll, describe, expect, it, vi } from "vitest";
import { sql, eq } from "drizzle-orm";
import { buildApp } from "../src/app";
import { db } from "../src/db";
import { redis } from "../src/db/redis";
import { links, clicks, users } from "../src/db/schema";

const app = buildApp();

beforeEach(async () => {
    await db.execute(sql`TRUNCATE links, clicks RESTART IDENTITY CASCADE`);
    await redis.flushdb();
});

afterAll(() => app.close());

async function getToken(email: string) {
  const creds = { email, password: "password123" };
  await app.inject({ method: "POST", url: "/auth/register", payload: creds });
  const res = await app.inject({ method: "POST", url: "/auth/login", payload: creds });
  return res.json().token as string;
}

describe("link ownership", () => {
  const shorten = (payload: object, token?: string) =>
    app.inject({
      method: "POST", url: "/shorten", payload,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });

  it("anonymous links have no owner", async () => {
    const res = await shorten({ url: "https://example.com" });
    expect(res.statusCode).toBe(201);
    const [link] = await db.select().from(links).where(eq(links.code, res.json().code));
    expect(link.userId).toBeNull();
  });

  it("links created while logged in belong to that user", async () => {
    const token = await getToken("a@example.com");
    const res = await shorten({ url: "https://example.com" }, token);
    expect(res.statusCode).toBe(201);
    const [user] = await db.select().from(users).where(eq(users.email, "a@example.com"));
    const [link] = await db.select().from(links).where(eq(links.code, res.json().code));
    expect(link.userId).toBe(user.id);
  });

  it("rejects an invalid token with 401", async () => {
    const res = await shorten({ url: "https://example.com" }, "not-a-real-token");
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe("Unauthorized");
  });

  it("gives each user their own link for the same URL", async () => {
    const tokenA = await getToken("a@example.com");
    const tokenB = await getToken("b@example.com");
    const a = await shorten({ url: "https://example.com" }, tokenA);
    const b = await shorten({ url: "https://example.com" }, tokenB);
    expect(a.json().code).not.toBe(b.json().code);
  });

  it("returns the same link when one user shortens a URL twice", async () => {
    const token = await getToken("a@example.com");
    const first = await shorten({ url: "https://example.com" }, token);
    const second = await shorten({ url: "https://example.com" }, token);
    expect(second.json().code).toBe(first.json().code);
  });
});

describe("POST /shorten", () => {
    it("rejects reserved custom codes", async () => {
        const res = await app.inject({
            method: "POST", url: "/shorten",
            payload: { url: "https://example.com", customCode: "health" },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toMatchObject({
            error: "That code is reserved",
            requestId: expect.any(String),
        });
    });

    it("creates a link", async () => {
        const res = await app.inject({
            method: "POST", url: "/shorten",
            payload: { url: "https://example.com" },
        });
        expect(res.statusCode).toBe(201);
        expect(res.json().code).toBeTruthy();
    });

    it("rejects non-http URLs", async () => {
        const res = await app.inject({
            method: "POST", url: "/shorten",
            payload: { url: "ftp://example.com" },
        });
        expect(res.statusCode).toBe(400);
    });

    it("rejects malformed URLs through the global error handler", async () => {
        const res = await app.inject({
            method: "POST", url: "/shorten",
            payload: { url: "not a URL" },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toMatchObject({
            error: "Invalid URL",
            requestId: expect.any(String),
        });
    });

    it("returns 409 when a custom code is taken", async () => {
        await app.inject({ method: "POST", url: "/shorten",
            payload: { url: "https://a.com", customCode: "mine" } });
        const res = await app.inject({ method: "POST", url: "/shorten",
            payload: { url: "https://b.com", customCode: "mine" } });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toMatchObject({
            error: "Custom code is already in use",
            requestId: expect.any(String),
        });
    });

    it("does not swallow unexpected errors", async () => {
        const select = vi.spyOn(db, "select").mockImplementationOnce(() => {
            throw new Error("database unavailable");
        });

        try {
            const res = await app.inject({
                method: "POST",
                url: "/shorten",
                payload: { url: "https://example.com" },
            });
            expect(res.statusCode).toBe(500);
        } finally {
            select.mockRestore();
        }
    });
});

describe("GET /health", () => {
    it("returns ok", async () => {
        const res = await app.inject({ method: "GET", url: "/health" });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ status: "ok" });
    });
});

describe("GET /", () => {
    it("returns API name and endpoints", async () => {
        const res = await app.inject({ method: "GET", url: "/" });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({
            name: "URL shortener API",
            endpoints: [
                "POST /shorten",
                "GET /:code",
                "GET /:code/stats",
                "POST /auth/register",
                "POST /auth/login",
                "GET /me/links",
            ],
        });
    });
});

describe("GET /:code", () => {
    it("redirects and records a click", async () => {
        await app.inject({ method: "POST", url: "/shorten",
            payload: { url: "https://example.com", customCode: "abc" } });

        const res = await app.inject({ method: "GET", url: "/abc",
            headers: { referer: "https://google.com" } });
        expect(res.statusCode).toBe(302);
        expect(res.headers.location).toBe("https://example.com");

        // the click insert isn't awaited, so wait for it to land
        await vi.waitFor(async () => {
            const rows = await db.select().from(clicks);
            expect(rows).toHaveLength(1);
            expect(rows[0].referrer).toBe("https://google.com");
        });
    });

    it("returns 404 for an unknown code", async () => {
        const res = await app.inject({ method: "GET", url: "/nope" });
        expect(res.statusCode).toBe(404);
    });
});

describe("GET /:code/stats", () => {
    it("counts clicks and groups them by day", async () => {
        await app.inject({ method: "POST", url: "/shorten",
            payload: { url: "https://example.com", customCode: "abc" } });

        for (let i = 0; i < 3; i++) {
            await app.inject({ method: "GET", url: "/abc" });
        }

        await vi.waitFor(async () => {
            const res = await app.inject({ method: "GET", url: "/abc/stats" });
            const body = res.json();
            expect(body.clicks).toBe(3);
            expect(body.perDay).toHaveLength(1);
            expect(body.perDay[0].clicks).toBe(3);
        });
    });
});

describe("GET /me/links", () => {
  const auth = (token: string) => ({ authorization: `Bearer ${token}` });

  it("requires a token", async () => {
    const res = await app.inject({ method: "GET", url: "/me/links" });
    expect(res.statusCode).toBe(401);
  });

  it("lists only my links, with click counts", async () => {
    const tokenA = await getToken("a@example.com");
    const tokenB = await getToken("b@example.com");

    await app.inject({ method: "POST", url: "/shorten",
      payload: { url: "https://a.com", customCode: "alink" }, headers: auth(tokenA) });
    await app.inject({ method: "POST", url: "/shorten",
      payload: { url: "https://b.com", customCode: "blink" }, headers: auth(tokenB) });
    await app.inject({ method: "GET", url: "/alink" });
    await app.inject({ method: "GET", url: "/alink" });

    await vi.waitFor(async () => {
      const res = await app.inject({ method: "GET", url: "/me/links", headers: auth(tokenA) });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toHaveLength(1);
      expect(body[0].code).toBe("alink");
      expect(body[0].clicks).toBe(2);
    });

    // a link with no clicks still shows up, with 0
    const resB = await app.inject({ method: "GET", url: "/me/links", headers: auth(tokenB) });
    expect(resB.json()[0].clicks).toBe(0);
  });
});

describe("stats access", () => {
  it("owned links need the owner's token", async () => {
    const owner = await getToken("a@example.com");
    const other = await getToken("b@example.com");
    await app.inject({ method: "POST", url: "/shorten",
      payload: { url: "https://a.com", customCode: "mine1" },
      headers: { authorization: `Bearer ${owner}` } });

    const anon = await app.inject({ method: "GET", url: "/mine1/stats" });
    expect(anon.statusCode).toBe(401);

    const wrong = await app.inject({ method: "GET", url: "/mine1/stats",
      headers: { authorization: `Bearer ${other}` } });
    expect(wrong.statusCode).toBe(403);

    const ok = await app.inject({ method: "GET", url: "/mine1/stats",
      headers: { authorization: `Bearer ${owner}` } });
    expect(ok.statusCode).toBe(200);
  });
});