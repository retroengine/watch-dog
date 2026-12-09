import { z } from 'zod';
import { UserName } from '../me';

/**
 * The services contact form (section M10 step 2). `website` is the honeypot: hidden from people, so only
 * bots fill it in. The API accepts any value there and silently drops those messages.
 */
export const ContactMessage = z
  .object({
    name: UserName,
    email: z.email('Enter a valid email address').max(254),
    message: z
      .string()
      .trim()
      .min(10, 'Tell us a little more (10 characters at least)')
      .max(5000)
      // PostgreSQL text can't hold NUL; refusing it here keeps a stranger from causing a 500.
      .refine((t) => !t.includes('\u0000'), 'Cannot contain a NUL character'),
    website: z.string().max(500).default(''),
  })
  .strict();
export type ContactMessageInput = z.input<typeof ContactMessage>;
export type ContactMessage = z.output<typeof ContactMessage>;
