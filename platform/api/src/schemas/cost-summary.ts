import { z } from 'zod';

export const CostTopLabSchema = z.object({
  labId: z.string(),
  name: z.string(),
  ownerEmail: z.string(),
  costUsd: z.number(),
});
export type CostTopLab = z.infer<typeof CostTopLabSchema>;

export const CostTopOwnerSchema = z.object({
  ownerEmail: z.string(),
  totalUsd: z.number(),
  labCount: z.number(),
  // The owner's all-time earliest lab — a new account spending heavily this
  // window is the abuse signal, which windowed spend alone can't show.
  firstLabAt: z.string(),
});
export type CostTopOwner = z.infer<typeof CostTopOwnerSchema>;

export const CostWindowSchema = z.object({
  since: z.string(),
  totalUsd: z.number(),
  topLabs: z.array(CostTopLabSchema),
  topOwners: z.array(CostTopOwnerSchema),
});
export type CostWindow = z.infer<typeof CostWindowSchema>;

export const CostSummarySchema = z.object({
  checkedAt: z.string(),
  allTime: z.object({
    totalUsd: z.number(),
    labsTracked: z.number(),
    labsUntracked: z.number(),
    avgPerLabUsd: z.number(),
  }),
  windows: z.object({
    currentMonth: CostWindowSchema,
    trailing30d: CostWindowSchema,
  }),
});
export type CostSummary = z.infer<typeof CostSummarySchema>;
