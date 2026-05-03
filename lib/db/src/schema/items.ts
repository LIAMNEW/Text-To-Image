import { pgTable, text, serial, doublePrecision, jsonb, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const itemsTable = pgTable("items", {
  id: serial("id").primaryKey(),
  category: text("category").notNull(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  price: doublePrecision("price").notNull(),
  currency: text("currency").notNull().default("AUD"),
  location: text("location").notNull(),
  scope: text("scope").notNull(),
  imageUrl: text("image_url").notNull(),
  externalUrl: text("external_url"),
  priceSource: text("price_source").notNull().default("curated"),
  lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }),
  vibeVector: jsonb("vibe_vector").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertItemSchema = createInsertSchema(itemsTable).omit({ id: true, createdAt: true });
export type InsertItem = z.infer<typeof insertItemSchema>;
export type Item = typeof itemsTable.$inferSelect;
