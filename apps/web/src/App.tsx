import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { BranchProvider } from './context/BranchContext';
import { JobsProvider } from './context/JobsContext';
import { ActivityProvider } from './context/ActivityContext';
import { ComponentsShowcasePage } from './pages/dev/ComponentsShowcasePage';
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
import { ModulePlaceholderPage } from './pages/ModulePlaceholderPage';

export function App() {
  return (
    <AuthProvider>
      <BranchProvider>
        <JobsProvider>
          <ActivityProvider>
            <BrowserRouter>
              <Routes>
                <Route path="/dev/components" element={<ComponentsShowcasePage />} />

                {/* Sign-in */}
                <Route path="/login" element={<LoginPage />} />
                <Route path="/login/setup-2fa" element={<LoginMfaSetupPage />} />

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
                <Route path="/tags/types" element={<TagsPrintPage />} />
                <Route path="/tags/templates/:id?" element={<TagsTemplatesPage />} />

                <Route path="/audits" element={<Navigate to="/audits/today" replace />} />
                <Route path="/audits/sessions/:id" element={<AuditResultPage />} />
                <Route path="/audits/:tab" element={<AuditsPage />} />

                <Route path="/missing" element={<Navigate to="/missing/workbench" replace />} />
                <Route path="/missing/:tab" element={<MissingPage />} />

                {/* Operations */}
                <Route path="/operations" element={<Navigate to="/operations/transfers" replace />} />
                <Route path="/operations/transfers/:id" element={<ModulePlaceholderPage module="operations" title="Transfer detail" />} />
                <Route path="/operations/:tab" element={<ModulePlaceholderPage module="operations" title="Operations" />} />

                <Route path="/reports" element={<ModulePlaceholderPage module="reports" title="Reports" />} />
                <Route path="/reports/saved" element={<ModulePlaceholderPage module="reports" title="Saved and scheduled" />} />
                <Route path="/reports/exports" element={<ModulePlaceholderPage module="reports" title="Exports" />} />
                <Route path="/reports/:key" element={<ModulePlaceholderPage module="reports" title="Report viewer" />} />

                {/* Administration */}
                <Route path="/devices" element={<Navigate to="/devices/handhelds" replace />} />
                <Route path="/devices/:tab" element={<ModulePlaceholderPage module="devices" title="Devices" />} />

                <Route path="/users" element={<ModulePlaceholderPage module="users" title="Users & Roles" />} />
                <Route path="/users/invites" element={<ModulePlaceholderPage module="users" title="Invites" />} />
                <Route path="/users/:id" element={<ModulePlaceholderPage module="users" title="User detail" />} />
                <Route path="/roles" element={<ModulePlaceholderPage module="users" title="Roles and permissions" />} />
                <Route path="/roles/:id" element={<ModulePlaceholderPage module="users" title="Role editor" />} />

                <Route path="/settings" element={<Navigate to="/settings/company" replace />} />
                <Route path="/settings/:section" element={<ModulePlaceholderPage module="settings" title="Settings" />} />

                <Route path="/activity" element={<ModulePlaceholderPage module="activity" title="Activity log" />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </BrowserRouter>
          </ActivityProvider>
        </JobsProvider>
      </BranchProvider>
    </AuthProvider>
  );
}
