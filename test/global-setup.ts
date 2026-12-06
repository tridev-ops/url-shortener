import { resolve } from "node:path";
import dotenv from "dotenv";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

export default async function globalSetup() {
  const env = dotenv.config({
    path: resolve(process.cwd(), ".env.test"),
    override: true,
  });
  if (env.error) throw env.error;

  const connectionString = env.parsed?.DATABASE_URL;
  if (!connectionString) {
    throw new Error(".env.test must define DATABASE_URL for test migrations");
  }

  const pool = new Pool({ connectionString });
  try {
    await migrate(drizzle(pool), {
      migrationsFolder: resolve(process.cwd(), "drizzle"),
    });
  } finally {
    await pool.end();
  }
}
