import { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { users } from "./db/schema";
import { getPgErrorCode } from "./routes";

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

    try {
      const [user] = await db
        .insert(users)
        .values({ email: email.toLowerCase(), passwordHash })
        .returning({ id: users.id, email: users.email });
      return reply.code(201).send(user);
    } catch (err) {
      if (getPgErrorCode(err) === "23505") {
        return reply.code(409).send({ error: "Email already registered" });
      }
      throw err;
    }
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

    const token = app.jwt.sign({ sub: String(user.id) }, { expiresIn: "1h" });
    return { token };
  });
}