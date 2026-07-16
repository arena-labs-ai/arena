import { useEffect } from 'react';
import { Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { BenchTopBar } from './components/bench-top-bar.js';
import { emailFromDeniedError, isEmailNotAllowedError } from './lib/api.js';
import { useOidc } from './lib/oidc.js';
import { useMe } from './lib/use-me.js';
import { About } from './pages/about/about.js';
import { AccessDeniedScreen } from './pages/access-denied/access-denied-screen.js';
import { AdminPage } from './pages/admin/admin-page.js';
import { AdminUserDetail } from './pages/admin/user-detail.js';
import { Home } from './pages/dashboard/home/index.js';
import { LabDetail } from './pages/labs/detail.js';
import { MonitoringPage } from './pages/monitoring/index.js';
import { RefineLab } from './pages/refine-lab/refine-lab.js';

export const App = () => (
  <>
    <Routes>
      <Route element={<PublicLayout />}>
        <Route path="/" element={<Navigate to="/dashboard" replace />} />
        <Route path="/dashboard" element={<Home />} />
        <Route path="/refine-lab" element={<RefineLab />} />
        <Route path="/about" element={<About />} />
        {/* /wizard is folded into /dashboard — keep the URL alive as a redirect. */}
        <Route path="/wizard" element={<Navigate to="/dashboard" replace />} />
      </Route>
      <Route element={<AuthenticatedLayout />}>
        <Route path="/labs/:labId" element={<LabDetail />} />
      </Route>
      <Route element={<AdminLayout />}>
        <Route path="/monitoring" element={<MonitoringPage />} />
        <Route path="/admin" element={<AdminPage />} />
        <Route path="/admin/users/:sub" element={<AdminUserDetail />} />
      </Route>
      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
    <Toaster richColors position="bottom-right" />
  </>
);

// /me runs once per session as the auth probe. A 403 email_not_allowed
// response means Keycloak issued a token but the API rejected it — surface
// the access-denied screen instead of routing into the app. The probe only
// runs while logged in, so anonymous visitors make no authenticated calls.
const SharedLayout = () => {
  const { isUserLoggedIn } = useOidc();
  const meQuery = useMe();

  if (isUserLoggedIn && isEmailNotAllowedError(meQuery.error)) {
    return <AccessDeniedScreen email={emailFromDeniedError(meQuery.error)} />;
  }
  return (
    <div className="flex min-h-screen flex-col bg-bench-surface">
      <BenchTopBar />
      <main className="flex-1 p-6">
        <Outlet />
      </main>
    </div>
  );
};

const PublicLayout = () => <SharedLayout />;

const RedirectToLogin = () => {
  const { login } = useOidc({ assert: 'user not logged in' });
  useEffect(() => {
    void login();
  }, [login]);
  return null;
};

const AuthenticatedLayout = () => {
  const { isUserLoggedIn } = useOidc();
  if (!isUserLoggedIn) {
    return <RedirectToLogin />;
  }
  return <SharedLayout />;
};

// Admin routes require both a session and the server's isAdmin verdict. The
// admin body only renders once isAdmin is confirmed true — while /me resolves we
// show the chrome with an empty body (never the admin content), and a confirmed
// non-admin is bounced to the dashboard.
const AdminLayout = () => {
  const { isUserLoggedIn } = useOidc();
  const meQuery = useMe();
  if (!isUserLoggedIn) {
    return <RedirectToLogin />;
  }
  // A failed /me (after retries) leaves data undefined forever — bounce to the
  // dashboard rather than stranding on the empty shell. SharedLayout there still
  // surfaces AccessDeniedScreen if the failure was email_not_allowed.
  if (meQuery.isError) {
    return <Navigate to="/dashboard" replace />;
  }
  if (meQuery.data && !meQuery.data.isAdmin) {
    return <Navigate to="/dashboard" replace />;
  }
  // Don't mount admin pages until the server confirms admin — avoids briefly
  // exposing the admin surface to a logged-in non-admin while /me is in flight.
  if (!meQuery.data?.isAdmin) {
    return (
      <div className="flex min-h-screen flex-col bg-bench-surface">
        <BenchTopBar />
        <main className="flex-1 p-6" />
      </div>
    );
  }
  return <SharedLayout />;
};
