import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';

interface RequireAuthProps {
  requiredPermission?: string;
}

/**
 * Strict authentication gate for every protected web admin route.
 * - While checking the session (/api/auth/me), renders a clean loading indicator
 *   (never flashes protected page content).
 * - Unauthenticated or pre-MFA users are immediately redirected to /login?next=<path>.
 * - Users missing a route-level permission are shown an access-denied message.
 */
export function RequireAuth({ requiredPermission }: RequireAuthProps) {
  const { isLoading, isAuthenticated, explicitlySignedOut, sessionExpired, user, hasPermission } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div
        role="status"
        aria-live="polite"
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--c-surface)',
          color: 'var(--c-text-muted)',
          fontFamily: 'var(--font-body)',
          fontSize: 14,
          fontWeight: 500,
        }}
      >
        Verifying session…
      </div>
    );
  }

  if (!isAuthenticated || !user || !user.mfaVerified) {
    if (sessionExpired) {
      return <Navigate to="/login?reason=session-expired" replace />;
    }
    const requested = `${location.pathname}${location.search}`;
    const nextParam =
      !explicitlySignedOut && requested && requested !== '/'
        ? `?next=${encodeURIComponent(requested)}`
        : '';
    return <Navigate to={`/login${nextParam}`} replace />;
  }

  if (requiredPermission && !hasPermission(requiredPermission)) {
    return (
      <div
        role="alert"
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--c-surface)',
          padding: 24,
        }}
      >
        <div
          style={{
            maxWidth: 420,
            padding: 28,
            borderRadius: 'var(--r-card)',
            background: 'var(--c-card)',
            border: '1px solid var(--c-border)',
            textAlign: 'center',
          }}
        >
          <h1 style={{ margin: '0 0 8px', fontFamily: 'var(--font-heading)', fontSize: 20 }}>
            Access restricted
          </h1>
          <p style={{ margin: 0, fontSize: 14, color: 'var(--c-text-muted)' }}>
            Your role ({user.roleLabel}) does not have permission to view this page.
          </p>
        </div>
      </div>
    );
  }

  return <Outlet />;
}
