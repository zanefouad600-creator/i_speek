import { z } from 'zod';

/**
 * Upload form schema mirroring `UploadContentDto` in the backend:
 * title is trimmed, required, and at most 255 characters.
 */
export const uploadContentSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, 'Document title is required.')
    .max(255, 'Document title must be at most 255 characters.'),
});

export type UploadContentFormValues = z.infer<typeof uploadContentSchema>;
