import { useOidc } from './oidc.js';

/**
 * Gate an action behind authentication. When the user is logged in (including
 * demo mode, where `isUserLoggedIn` is always true) `onAuthenticated` runs
 * directly. When logged out, `beforeLoginRedirect` runs synchronously right
 * before the browser is redirected to the Keycloak login page via
 * `oidc.login()` (which returns to the current URL afterwards) — use it for
 * pre-redirect work that must survive the full-page navigation, such as
 * persisting form state or firing analytics. It is not for stay-on-page UI.
 */
export const useLoginGate = () => {
  const oidc = useOidc();

  const runGated = (onAuthenticated: () => void, beforeLoginRedirect?: () => void) => {
    if (oidc.isUserLoggedIn) {
      onAuthenticated();
      return;
    }
    beforeLoginRedirect?.();
    void oidc.login();
  };

  return { runGated, isUserLoggedIn: oidc.isUserLoggedIn };
};
