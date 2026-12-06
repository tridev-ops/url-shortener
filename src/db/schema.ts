import { pgTable, serial, text, integer, timestamp, index } from "drizzle-orm/pg-core";
  
export const links = pgTable("links", {
  id: serial("id").primaryKey(),
  code: text("code").notNull().unique(),
  originalUrl: text("original_url").notNull(),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  index("links_user_id_idx").on(t.userId),
]);

export const clicks = pgTable("clicks", {
  id: serial("id").primaryKey(),
  urlId: integer("url_id")
    .notNull()
    .references(() => links.id, { onDelete: "cascade" }),
  clickedAt: timestamp("clicked_at", { withTimezone: true }).notNull().defaultNow(),
  referrer: text("referrer"),
});

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export type Link = typeof links.$inferSelect;
export type NewLink = typeof links.$inferInsert;
export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;