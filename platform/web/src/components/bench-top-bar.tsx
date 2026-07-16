import { LogOut } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { cn } from '../lib/cn.js';
import { demoMode } from '../lib/env.js';
import { useOidc } from '../lib/oidc.js';
import { useMe } from '../lib/use-me.js';
import { Text } from './bench/text.js';

// The active tab is matched by path + hash. NavLink's default isActive ignores
// the hash, which is why we hand-roll the active check.
const TABS = [{ to: '/dashboard', label: 'HOME', activeHash: '' }];

export const BenchTopBar = () => {
  const { isUserLoggedIn } = useOidc();
  const location = useLocation();
  const meQuery = useMe();
  const isAdmin = meQuery.data?.isAdmin ?? false;
  return (
    <header className="bg-bench-surface">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
        <Link to="/dashboard" className="flex items-center">
          <Text variant="brand">Arena.</Text>
        </Link>
        <nav className="flex items-center">
          {TABS.map(tab => {
            const isActive = location.pathname === '/dashboard' && location.hash === tab.activeHash;
            return (
              <Link
                key={tab.to}
                to={tab.to}
                className={cn(
                  'flex items-center justify-center border-b border-solid px-4 py-1',
                  isActive ? 'border-bench-accent' : 'border-transparent',
                )}
              >
                <Text variant={isActive ? 'nav' : 'navMuted'}>{tab.label}</Text>
              </Link>
            );
          })}
          {isAdmin && (
            <>
              <Link
                to="/monitoring"
                className={cn(
                  'flex items-center justify-center border-b border-solid px-4 py-1',
                  location.pathname === '/monitoring' ? 'border-bench-accent' : 'border-transparent',
                )}
              >
                <Text variant={location.pathname === '/monitoring' ? 'nav' : 'navMuted'}>MONITORING</Text>
              </Link>
              <Link
                to="/admin"
                className={cn(
                  'flex items-center justify-center border-b border-solid px-4 py-1',
                  location.pathname.startsWith('/admin') ? 'border-bench-accent' : 'border-transparent',
                )}
              >
                <Text variant={location.pathname.startsWith('/admin') ? 'nav' : 'navMuted'}>ADMIN</Text>
              </Link>
            </>
          )}
          <Link
            to="/about"
            className={cn(
              'flex items-center justify-center border-b border-solid px-4 py-1',
              location.pathname === '/about' ? 'border-bench-accent' : 'border-transparent',
            )}
          >
            <Text variant={location.pathname === '/about' ? 'nav' : 'navMuted'}>ABOUT</Text>
          </Link>
        </nav>
        <div className="flex items-center gap-3">{isUserLoggedIn ? <SessionMenu /> : <AuthActions />}</div>
      </div>
    </header>
  );
};

// Logged-in controls: the account email and a logout (or demo-reset) button.
const SessionMenu = () => {
  const { decodedIdToken, logout } = useOidc({ assert: 'user logged in' });
  const sessionActionLabel = demoMode ? 'Reset demo' : 'Logout';
  return (
    <>
      <Text variant="body" className="text-[13px] text-bench-ink-muted">
        {decodedIdToken.email}
      </Text>
      <button
        type="button"
        onClick={() => {
          if (demoMode) {
            window.location.reload();
            return;
          }
          void logout({ redirectTo: 'home' });
        }}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-bench-ink/20 px-3 py-1.5 transition-colors hover:bg-bench-ink/5"
      >
        <LogOut className="size-3.5 text-bench-ink-soft" />
        <Text variant="body" className="text-[13px] text-bench-ink-soft">
          {sessionActionLabel}
        </Text>
      </button>
    </>
  );
};

// Logged-out controls: Sign in routes to Keycloak login; Sign up sends
// prompt=create to land on the registration flow.
const AuthActions = () => {
  const { login } = useOidc({ assert: 'user not logged in' });
  return (
    <>
      <button
        type="button"
        onClick={() => {
          void login();
        }}
        className="inline-flex cursor-pointer items-center px-1 py-1.5 hover:underline"
      >
        <Text variant="body" className="text-[13px] text-bench-accent">
          Log In
        </Text>
      </button>
      <button
        type="button"
        onClick={() => {
          void login({ extraQueryParams: { prompt: 'create' } });
        }}
        className="inline-flex cursor-pointer items-center rounded-full bg-bench-accent px-3 py-1.5 transition-colors hover:bg-bench-accent/90"
      >
        <Text variant="body" className="text-[13px] text-bench-on-accent">
          Sign up
        </Text>
      </button>
    </>
  );
};
