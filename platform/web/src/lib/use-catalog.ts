import type { Catalog } from '@arena/api/contract';
import { useQuery } from '@tanstack/react-query';
import { api } from './api.js';

// The capability menu + size bands, served from the spawner yaml. Immutable per
// deploy, and the endpoint is public, so fetch once and never refetch (no login
// gate — the lab builder renders it before sign-in).
export const useCatalog = () =>
  useQuery<Catalog>({ queryKey: ['catalog'], queryFn: () => api.catalog(), staleTime: Infinity });
