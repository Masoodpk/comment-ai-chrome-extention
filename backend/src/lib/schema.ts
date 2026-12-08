import { z } from "zod";

export const PLATFORMS = ["linkedin", "x", "facebook", "instagram", "reddit", "youtube", "other"] as const;
export const TONES = ["friendly", "professional", "supportive", "funny", "insightful", "curious", "witty", "disagree"] as const;
export const LENGTHS = ["short", "medium", "long"] as const;
// Always exactly this many options; clients can't ask for more.
export const VARIANTS = 3;

export const generateSchema = z.object({
  postText: z.string().trim().min(1, "postText is required").max(8000),
  author: z.string().trim().max(200).optional(),
  platform: z.enum(PLATFORMS).default("other"),
  // Page the comment is for (origin + path), shown in the monitoring API
  pageUrl: z.string().trim().max(2000).optional(),
  tone: z.enum(TONES).default("friendly"),
  length: z.enum(LENGTHS).default("short"),
  language: z.string().trim().max(40).default("auto"),
  instructions: z.string().trim().max(500).optional(),
  // Existing replies in the thread, so the comment doesn't repeat them
  existingComments: z.array(z.string().max(1000)).max(10).optional(),
  // When replying to a comment rather than the post itself
  replyTo: z.string().trim().max(2000).optional(),
  emojis: z.boolean().default(false),
  // Images in the post (photos, posters, screenshots). The server downloads them for Gemini.
  images: z
    .array(z.object({ url: z.string().trim().url().max(2000), alt: z.string().trim().max(500).optional() }))
    .max(2)
    .optional(),
});

export type GenerateInput = z.infer<typeof generateSchema>;
