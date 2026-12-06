import "@fastify/jwt";
import { FastifyReply, FastifyRequest } from "fastify";

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: { sub: string };
    user: { sub: string };
  }
}

export async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
  try {
    await request.jwtVerify();
  } catch {
    return reply.code(401).send({ error: "Unauthorized" });
  }
}

// No Authorization header: continue as anonymous. A header that's present
// but invalid or expired is still a 401, instead of silently becoming anonymous.
export async function optionalAuth(request: FastifyRequest, reply: FastifyReply) {
  if (!request.headers.authorization) return;
  return requireAuth(request, reply);
}