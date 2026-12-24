import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { BranchProvider } from './context/BranchContext';
import { JobsProvider } from './context/JobsContext';
import { RequireAuth } from './components/auth/RequireAuth';
import { ScrollToTop } from './components/shell/ScrollToTop';
import { LoginPage } from './pages/auth/LoginPage';
import { LoginMfaSetupPage } from './pages/auth/LoginMfaSetupPage';
import { DashboardPage } from './pages/dashboard/DashboardPage';
import { AssetsPage } from './pages/assets/AssetsPage';
import { AssetDetailPage } from './pages/assets/AssetDetailPage';
import { AssetFormPage } from './pages/assets/AssetFormPage';
import { AssetImportPage } from './pages/assets/AssetImportPage';
import { LocationsPage } from './pages/locations/LocationsPage';
import { MastersPage } from './pages/masters/MastersPage';
import { TagsPrintPage } from './pages/tags/TagsPrintPage';
import { TagsTemplatesPage } from './pages/tags/TagsTemplatesPage';
import { AuditsPage } from './pages/audits/AuditsPage';
import { AuditResultPage } from './pages/audits/AuditResultPage';
import { MissingPage } from './pages/missing/MissingPage';
import { OperationsPage } from './pages/operations/OperationsPage';
import { MyAssetsPage } from './pages/operations/MyAssetsPage';
import { ReportsPage } from './pages/reports/ReportsPage';
import { PrintView } from './pages/reports/PrintView';
import { DevicesPage } from './pages/devices/DevicesPage';
import { UsersPage } from './pages/users/UsersPage';
import { InvitePage, ResetPage } from './pages/auth/LinkPages';
import { SettingsPage } from './pages/settings/SettingsPage';
import { NotificationsPage } from './pages/notifications/NotificationsPage';
import { PublicProfilePage } from './pages/public/PublicProfilePage';
import { SelfVerifyPage } from './pages/public/SelfVerifyPage';
import { ActivityPage } from './pages/activity/ActivityPage';
import { SearchPage } from './pages/search/SearchPage';
import { MySecurityPage } from './pages/security/MySecurityPage';

export function App() {
  return (
    <AuthProvider>
      <BranchProvider>
        <JobsProvider>
            <BrowserRouter>
              <ScrollToTop />
              <Routes>
                {/* Public auth routes ONLY */}
                <Route path="/login" element={<LoginPage />} />
                <Route path="/login/setup-2fa" element={<LoginMfaSetupPage />} />
                <Route path="/invite/:token" element={<InvitePage />} />
                <Route path="/reset/:token" element={<ResetPage />} />
                {/* Read-only profile pages opened from a QR or link on a label; no sign-in */}
                <Route path="/q/:company/:kind/:code" element={<PublicProfilePage />} />
                {/* 1-Click Employee Self-Verification link; no sign-in */}
                <Route path="/verify/:token" element={<SelfVerifyPage />} />

                {/* All application pages require a verified authenticated session */}
                <Route element={<RequireAuth />}>

                  {/* Dashboard */}
                  <Route path="/" element={<DashboardPage />} />

                  {/* Register */}
                  <Route path="/assets" element={<AssetsPage />} />
                  <Route path="/assets/new" element={<AssetFormPage />} />
                  <Route path="/assets/import" element={<AssetImportPage />} />
                  <Route path="/assets/:id/edit" element={<AssetFormPage />} />
                  <Route path="/assets/:id/:tab?" element={<AssetDetailPage />} />

                  <Route path="/locations/:locationId?" element={<LocationsPage />} />
                  <Route path="/masters/:list?" element={<MastersPage />} />

                  {/* RFID */}
                  <Route path="/tags" element={<Navigate to="/tags/print" replace />} />
                  <Route path="/tags/print" element={<TagsPrintPage />} />
                  <Route path="/tags/batches/:id?" element={<TagsPrintPage />} />
                  <Route path="/tags/jobs/:id?" element={<TagsPrintPage />} />
                  <Route path="/tags/types" element={<TagsPrintPage />} />
                  <Route path="/tags/templates/:id?" element={<TagsTemplatesPage />} />

                  <Route path="/audits" element={<Navigate to="/audits/today" replace />} />
                  <Route path="/audits/sessions/:id" element={<AuditResultPage />} />
                  <Route path="/audits/:tab" element={<AuditsPage />} />

                  <Route path="/missing" element={<Navigate to="/missing/workbench" replace />} />
                  <Route path="/missing/:tab" element={<MissingPage />} />

                  {/* Operations */}
                  <Route path="/operations" element={<Navigate to="/operations/transfers" replace />} />
                  <Route path="/operations/transfers/:id" element={<OperationsPage />} />
                  <Route path="/operations/:tab" element={<OperationsPage />} />
                  <Route path="/my-assets" element={<MyAssetsPage />} />

                  <Route path="/reports" element={<ReportsPage />} />
                  <Route path="/reports/saved" element={<ReportsPage />} />
                  <Route path="/reports/exports" element={<ReportsPage />} />
                  <Route path="/reports/:key" element={<ReportsPage />} />
                  <Route path="/reports/:key/print" element={<PrintView />} />

                  {/* Administration */}
                  <Route path="/devices" element={<Navigate to="/devices/handhelds" replace />} />
                  <Route path="/devices/handhelds/:id" element={<DevicesPage />} />
                  <Route path="/devices/:tab" element={<DevicesPage />} />

                  <Route path="/users" element={<UsersPage />} />
                  <Route path="/users/invites" element={<UsersPage />} />
                  <Route path="/users/:id" element={<UsersPage />} />
                  <Route path="/roles" element={<UsersPage />} />
                  <Route path="/roles/:id" element={<UsersPage />} />

                  <Route path="/settings" element={<Navigate to="/settings/company" replace />} />
                  <Route path="/settings/:section" element={<SettingsPage />} />

                  <Route path="/notifications" element={<NotificationsPage />} />
                  <Route path="/activity" element={<ActivityPage />} />
                  <Route path="/search" element={<SearchPage />} />
                  <Route path="/my-security" element={<MySecurityPage />} />
                </Route>

                {/* Catch-all routes through protected root -> redirects unauthenticated users to /login */}
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </BrowserRouter>
        </JobsProvider>
      </BranchProvider>
    </AuthProvider>
  );
}
