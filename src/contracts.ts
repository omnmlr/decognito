import { z } from "zod";

import { emojis, feedViews, postTypes } from "./model.ts";

import { usernamePattern, usernameGuidance } from "./usernames.ts";

export const username = z
  .string()
  .regex(usernamePattern, usernameGuidance)
  .toLowerCase();
export const password = z.string().min(1).max(256);
export const names = z.object({ username, password });
export const registration = names.extend({
  policy: z.literal(true),
  permanentUsername: z.literal(true),
  savedPassword: z.literal(true),
});
export const uuid = z.uuid();
export const slug = z.string().regex(/^[a-z][a-z-]{1,29}$/);
export const text = (max: number) => z.string().trim().min(1).max(max);
export const postInput = z
  .strictObject({
    requestId: uuid.optional(),
    title: text(120),
    body: text(2000),
    context: z.string().trim().max(1000).default(""),
    channels: z
      .array(slug)
      .min(1)
      .max(3)
      .refine((items) => new Set(items).size === items.length),
    type: z.enum(postTypes),
    options: z
      .array(text(80))
      .min(2)
      .max(6)
      .refine(
        (items) =>
          new Set(items.map((item) => item.toLowerCase())).size ===
          items.length,
      )
      .optional(),
    closesAt: z.iso.datetime().optional(),
  })
  .refine((post) =>
    post.type === "Poll"
      ? Boolean(post.options)
      : !post.options && !post.closesAt,
  );
export const postEdit = z.object({
  // Accept older clients' full post inputs, but never accept a byline edit.
  anonymous: z.never().optional(),
  authorKind: z.never().optional(),
  title: text(120),
  body: text(2000),
  context: z.string().trim().max(1000),
  solved: z.boolean().optional(),
});
export const replyInput = z.strictObject({
  requestId: uuid.optional(),
  body: text(2000),
  parent: uuid.optional(),
});
export const settingsInput = z.object({
  bio: z.string().trim().max(160).optional(),
  feedEnabled: z.boolean().optional(),
});
export const channelInput = z.object({
  subscribed: z.boolean().optional(),
  pinned: z.boolean().optional(),
  muted: z.boolean().optional(),
});
export const feedQuery = z.object({
  view: z.enum(feedViews).default("interests"),
  q: z.string().trim().max(100).default(""),
  channel: slug.optional(),
  author: username.optional(),
  type: z.enum(postTypes).optional(),
  status: z.enum(["solved", "unanswered"]).optional(),
  sort: z.enum(["recent", "popular"]).optional(),
  page: z.coerce.number().int().min(1).max(50).default(1),
});

export type PostInput = z.infer<typeof postInput>;
