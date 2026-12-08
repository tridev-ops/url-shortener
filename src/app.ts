// src/app.ts
import Fastify from "fastify";
import jwt from "@fastify/jwt";
import routes from "./routes";
import authRoutes from "./auth";

export function buildApp() {
  const app = Fastify({
    logger: process.env.NODE_ENV !== "test",
    trustProxy: true,
  });
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET is not configured");
  app.register(jwt, { secret });
  routes(app);
  authRoutes(app);
  return app;
}
