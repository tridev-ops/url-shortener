import "@fastify/jwt";
import { FastifyRequest } from "fastify";

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: { sub: string };
    user: { sub: string };
  }
}

export async function requireAuth(request: FastifyRequest) {
  await request.jwtVerify();
}

// No Authorization header: continue as anonymous. A header that's present
// but invalid or expired is still a 401, instead of silently becoming anonymous.
export async function optionalAuth(request: FastifyRequest) {
  if (!request.headers.authorization) return;
  return requireAuth(request);
}