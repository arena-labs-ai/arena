import type { Me } from '@arena/api/contract';
import { useQuery } from '@tanstack/react-query';
import { api, isEmailNotAllowedError } from './api.js';
import { useOidc } from './oidc.js';

// Canonical `/me` query, shared by the auth probe, the top bar, and the admin
// guard. Keyed ['me'] with staleTime Infinity so every caller reuses the single
// cached result rather than refetching. `isAdmin` here is the server's decision.
export const useMe = () => {
  const { isUserLoggedIn } = useOidc();
  return useQuery<Me>({
    queryKey: ['me'],
    queryFn: () => api.me(),
    enabled: isUserLoggedIn,
    retry: (failureCount, err) => !isEmailNotAllowedError(err) && failureCount < 1,
    staleTime: Infinity,
  });
};
