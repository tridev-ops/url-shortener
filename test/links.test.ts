import { beforeEach, afterAll, describe, expect, it, vi } from "vitest";
import { sql, eq } from "drizzle-orm";
import { buildApp } from "../src/app";
import { db } from "../src/db";
import { links, clicks } from "../src/db/schema";

const app = buildApp();

beforeEach(async () => {
    await db.execute(sql`TRUNCATE links, clicks RESTART IDENTITY CASCADE`);
    // also clear Redis db 1 (cache + rate-limit counters) so tests don't affect each other
});

afterAll(() => app.close());

describe("POST /shorten", () => {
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

    it("returns 409 when a custom code is taken", async () => {
        await app.inject({ method: "POST", url: "/shorten",
            payload: { url: "https://a.com", customCode: "mine" } });
        const res = await app.inject({ method: "POST", url: "/shorten",
            payload: { url: "https://b.com", customCode: "mine" } });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toEqual({ error: "Custom code is already in use" });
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
