import "dotenv/config";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { db } from "./db/index.js";

async function main() {
  try {
    await migrate(db, { migrationsFolder: "./drizzle" });
    console.log("Migrations applied");
  } catch (error) {
    console.error("Migration failed:", error);
    process.exitCode = 1;
  } finally {
    await db.$client.end();
  }
}

void main().catch((error) => {
  console.error("Migration cleanup failed:", error);
  process.exitCode = 1;
});
