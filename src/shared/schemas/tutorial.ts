import { z } from 'zod';
import { prefixedIdSchema } from './common';
import { stepSchema } from './step';

export const titleSourceSchema = z.enum(['template', 'ai', 'manual']);

export const tutorialSchema = z.object({
  id: prefixedIdSchema('tut'),
  title: z.string().max(80),
  titleSource: titleSourceSchema,
  summary: z.string().max(300),
  summarySource: titleSourceSchema,
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  lastExportAt: z.number().int().nonnegative().nullable(),
  deletedAt: z.number().int().nonnegative().nullable(),
  isSample: z.boolean(),
});

export type Tutorial = z.infer<typeof tutorialSchema>;
export type TitleSource = z.infer<typeof titleSourceSchema>;

export type TutorialFilter = 'all' | 'draft' | 'exported';
export type TutorialView = 'library' | 'trash';

export interface TutorialSummary extends Tutorial {
  stepCount: number;
  confirmedCount: number;
  coverPath: string | null;
  derivedStatus: 'draft' | 'exported';
}

export interface TutorialDetail {
  tutorial: Tutorial;
  steps: z.infer<typeof stepSchema>[];
}

export interface SampleMeta {
  key: string;
  title: string;
  summary: string;
  stepCount: number;
  loadedUnmodified: boolean;
}

export interface SampleLoadResult {
  tutorialIds: string[];
  created: number;
  opened: number;
}
