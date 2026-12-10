import { z } from 'zod';

export const FEEDBACK_KINDS = ['bug', 'idea', 'other'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

/** In-app feedback (section M11). `page` is where the user was, so a bug report says where it happened. */
export const CreateFeedbackInput = z
  .object({
    kind: z.enum(FEEDBACK_KINDS),
    message: z
      .string()
      .trim()
      .min(1, 'Write a message')
      .max(5000)
      .refine((t) => !t.includes('\u0000'), 'Cannot contain a NUL character'),
    // Only a path inside the app (`/monitors/…`), never a URL: admins see it, so it can't become a link
    // somewhere else (`//evil.example`, `/\evil.example`, `javascript:`).
    page: z
      .string()
      .trim()
      .max(300)
      .regex(/^\/(?![/\\])\S*$/, 'Must be a page path such as /dashboard')
      .refine((t) => !/\p{Cc}/u.test(t), 'Cannot contain control characters')
      .nullable()
      .default(null),
  })
  .strict();
export type CreateFeedbackInput = z.input<typeof CreateFeedbackInput>;

export type FeedbackDto = {
  id: number;
  userId: string | null;
  userEmail: string | null;
  kind: FeedbackKind;
  message: string;
  page: string | null;
  createdAt: string;
};
