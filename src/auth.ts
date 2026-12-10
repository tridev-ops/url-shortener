import { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { users } from "./db/schema";
import { HttpError } from "./errors";

const credentialsSchema = {
  body: {
    type: "object",
    required: ["email", "password"],
    properties: {
      email: { type: "string", format: "email", maxLength: 255 },
      password: { type: "string", minLength: 8, maxLength: 72 },
    },
    additionalProperties: false,
  },
};

export default function authRoutes(app: FastifyInstance) {
  app.post("/auth/register", { schema: credentialsSchema }, async (req, reply) => {
    const { email, password } = req.body as { email: string; password: string };
    const passwordHash = await bcrypt.hash(password, 10);

    const [user] = await db
      .insert(users)
      .values({ email: email.toLowerCase(), passwordHash })
      .onConflictDoNothing()
      .returning({ id: users.id, email: users.email });
    if (!user) {
      throw new HttpError(409, "Email already registered");
    }
    return reply.code(201).send(user);
  });

  app.post("/auth/login", { schema: credentialsSchema }, async (req, reply) => {
    const { email, password } = req.body as { email: string; password: string };
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, email.toLowerCase()))
      .limit(1);

    const ok = user && (await bcrypt.compare(password, user.passwordHash));
    if (!ok) {
      // same message for unknown email and wrong password, on purpose
      return reply.code(401).send({ error: "Invalid email or password" });
    }

    const token = (app as typeof app & { jwt: { sign(payload: { sub: string }, options: { expiresIn: string }): string } }).jwt.sign(
      { sub: String(user.id) },
      { expiresIn: "1h" }
    );
    return { token };
  });
}