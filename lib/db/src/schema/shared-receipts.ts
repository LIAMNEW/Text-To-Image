import { pgTable, text, doublePrecision, integer, jsonb, timestamp, index } from "drizzle-orm/pg-core";
import { z } from "zod/v4";

export const sharedReceiptsTable = pgTable(
  "shared_receipts",
  {
    slug: text("slug").primaryKey(),
    payload: jsonb("payload").notNull(),
    currency: text("currency").notNull(),
    subtotal: doublePrecision("subtotal").notNull(),
    itemCount: integer("item_count").notNull(),
    narrative: text("narrative").notNull(),
    userAgent: text("user_agent"),
    ipHash: text("ip_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    createdAtIdx: index("shared_receipts_created_at_idx").on(t.createdAt),
  }),
);

// Restrict externalUrl to a syntactically valid http(s) URL — these strings
// come from anonymous POST bodies and are rendered as clickable anchors on
// the public /r/:slug page, so any other scheme (javascript:, data:, etc.)
// would be a stored-XSS-style sink.
const httpUrlSchema = z
  .string()
  .max(2048)
  .refine(
    (v) => {
      try {
        const u = new URL(v);
        return u.protocol === "http:" || u.protocol === "https:";
      } catch {
        return false;
      }
    },
    { message: "externalUrl must be http(s)" },
  );

export const sharedReceiptItemSchema = z.object({
  id: z.union([z.number(), z.string()]),
  title: z.string().max(200),
  price: z.number(),
  currency: z.string().max(8),
  category: z.string().max(40),
  location: z.string().max(120).optional().nullable(),
  externalUrl: httpUrlSchema.optional().nullable(),
  priceSource: z.string().max(20).optional().nullable(),
  lastVerifiedAt: z.string().optional().nullable(),
});

export const sharedReceiptPayloadSchema = z.object({
  items: z.array(sharedReceiptItemSchema).min(1).max(40),
  subtotal: z.number().min(0),
  remainder: z.number(),
  currency: z.string().max(8),
  narrative: z.string().max(1200),
});

export type SharedReceiptPayload = z.infer<typeof sharedReceiptPayloadSchema>;
export type SharedReceiptRow = typeof sharedReceiptsTable.$inferSelect;
