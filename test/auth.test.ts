import { beforeEach, afterAll, describe, expect, it, vi } from "vitest";
import { sql, eq } from "drizzle-orm";
import { buildApp } from "../src/app";
import { db } from "../src/db";

const app = buildApp();

beforeEach(async () => {
    await db.execute(sql`TRUNCATE users RESTART IDENTITY CASCADE`);
});

afterAll(() => app.close());

describe("auth", () => {
  const creds = { email: "a@example.com", password: "password123" };

  it("registers a user without returning the hash", async () => {
    const res = await app.inject({ method: "POST", url: "/auth/register", payload: creds });
    expect(res.statusCode).toBe(201);
    expect(res.json().email).toBe(creds.email);
    expect(res.json().passwordHash).toBeUndefined();
  });

  it("rejects a duplicate email with 409", async () => {
    await app.inject({ method: "POST", url: "/auth/register", payload: creds });
    const res = await app.inject({ method: "POST", url: "/auth/register", payload: creds });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("Email already registered");
  });

  it("logs in and returns a token", async () => {
    await app.inject({ method: "POST", url: "/auth/register", payload: creds });
    const res = await app.inject({ method: "POST", url: "/auth/login", payload: creds });
    expect(res.statusCode).toBe(200);
    expect(res.json().token).toBeTruthy();
  });

  it("rejects a wrong password with 401", async () => {
    await app.inject({ method: "POST", url: "/auth/register", payload: creds });
    const res = await app.inject({
      method: "POST", url: "/auth/login",
      payload: { ...creds, password: "wrong-password" },
    });
    expect(res.statusCode).toBe(401);
  });
});