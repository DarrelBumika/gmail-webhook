import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { AuthProvider, RequireAuth } from './auth';
import { Sidebar } from './components/Sidebar';
import { ActivityPage } from './pages/ActivityPage';
import { DeliveryPage } from './pages/DeliveryPage';
import { DiscordPage } from './pages/DiscordPage';
import { LoginPage } from './pages/LoginPage';
import { MailboxesPage } from './pages/MailboxesPage';
import { OverviewPage } from './pages/OverviewPage';
import { PromptPage } from './pages/PromptPage';
import { SettingsPage } from './pages/SettingsPage';

function Shell() {
  return (
    <div className="shell">
      <Sidebar />
      <main className="content">
        <Outlet />
      </main>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter basename="/dashboard">
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            element={
              <RequireAuth>
                <Shell />
              </RequireAuth>
            }
          >
            <Route index element={<OverviewPage />} />
            <Route path="activity" element={<ActivityPage />} />
            <Route path="activity/:id" element={<DeliveryPage />} />
            <Route path="mailboxes" element={<MailboxesPage />} />
            <Route path="prompt" element={<PromptPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="discord" element={<DiscordPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
