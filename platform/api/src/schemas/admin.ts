import { z } from 'zod';
import { LabInstanceSchema } from './lab-instance.js';
import { LabSchema } from './lab.js';
import { RoleSchema } from './role.js';

// A running instance enriched with its lab name, so the admin UI can label the
// row without a per-lab lookup.
export const AdminInstanceRowSchema = LabInstanceSchema.extend({
  labName: z.string(),
});
export type AdminInstanceRow = z.infer<typeof AdminInstanceRowSchema>;

// A single row in the admin Users list. Carries the summary fields plus the
// user's running instances inline — the list is paged (bounded per page), so
// embedding them keeps the UI simple (no lazy per-row fetch on expand).
export const AdminUserSummarySchema = z.object({
  sub: z.string().min(1),
  email: z.string().min(1),
  role: RoleSchema,
  isAdmin: z.boolean(),
  labCount: z.number().int().nonnegative(),
  runningInstances: z.array(AdminInstanceRowSchema),
  // Most recent lab activity (created/updated); null if the user has no labs.
  lastActiveAt: z.coerce.date().nullable(),
});
export type AdminUserSummary = z.infer<typeof AdminUserSummarySchema>;

// Generic page envelope for the admin lists. Search is a server-side query, so
// `total` reflects the filtered result set, not the whole table.
const pageOf = <ItemSchema extends z.ZodTypeAny>(item: ItemSchema) =>
  z.object({
    items: z.array(item),
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    total: z.number().int().nonnegative(),
  });

export const AdminUsersPageSchema = pageOf(AdminUserSummarySchema);
export type AdminUsersPage = z.infer<typeof AdminUsersPageSchema>;

// Per-user labs page. Items are full Labs so the row can show status + the
// arena-global toggle without a second fetch.
export const AdminUserLabsPageSchema = pageOf(LabSchema);
export type AdminUserLabsPage = z.infer<typeof AdminUserLabsPageSchema>;

// Headline count of running instances across all users, for the admin page.
export const AdminInstancesOverviewSchema = z.object({
  totalRunning: z.number().int().nonnegative(),
});
export type AdminInstancesOverview = z.infer<typeof AdminInstancesOverviewSchema>;

export const SetGlobalInputSchema = z.object({ isGlobal: z.boolean() });
export type SetGlobalInput = z.infer<typeof SetGlobalInputSchema>;

// Query shape for the admin users list: paging + email search + field filters.
// `plan`/`hasRunning`/`hasLabs` are applied server-side so paging stays correct.
export type AdminUsersQuery = {
  page: number;
  search: string;
  plan?: 'premium' | 'free';
  hasRunning?: boolean;
  hasLabs?: boolean;
};

export type LabSortField = 'createdAt' | 'updatedAt';
export type SortOrder = 'asc' | 'desc';

// Query shape for a single user's labs list: paging + name search + sort by
// creation/update date. Applied server-side so paging stays correct.
export type AdminUserLabsQuery = {
  page: number;
  search?: string;
  sort?: LabSortField;
  order?: SortOrder;
};
