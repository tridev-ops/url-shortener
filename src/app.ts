// src/app.ts
import Fastify, { type FastifyError } from "fastify";
import jwt from "@fastify/jwt";
import routes from "./routes";
import authRoutes from "./auth";

export function buildApp() {
  const app = Fastify({
    logger: process.env.NODE_ENV !== "test",
    trustProxy: true,
  });

  app.setErrorHandler<FastifyError>((error, request, reply) => {
    const isJwtError = error.code?.startsWith("FST_JWT_") ?? false;
    const errorStatusCode = error.statusCode;
    const statusCode = isJwtError
      ? 401
      : typeof errorStatusCode === "number" &&
          Number.isInteger(errorStatusCode) &&
          errorStatusCode >= 400 &&
          errorStatusCode <= 599
        ? errorStatusCode
        : 500;

    if (statusCode >= 500) {
      request.log.error({ err: error }, "Unhandled request error");
    }

    return reply.code(statusCode).send({
      error:
        statusCode >= 500
          ? "Internal Server Error"
          : isJwtError
            ? "Unauthorized"
            : error.message,
      requestId: request.id,
    });
  });

  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET is not configured");
  app.register(jwt, { secret });
  routes(app);
  authRoutes(app);
  return app;
}
