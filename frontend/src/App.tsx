import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ThemeProvider } from './contexts/ThemeContext';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { ClusterProvider } from './contexts/ClusterContext';
import { TaskTrackerProvider } from './contexts/TaskTrackerContext';
import { ToastProvider } from './components/ui';
import { AppShell } from './components/layout/AppShell';
import { LoginPage } from './pages/LoginPage';

const DashboardPage = lazy(() =>
  import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage }))
);
const NodePage = lazy(() =>
  import('./pages/NodePage').then((m) => ({ default: m.NodePage }))
);
const GuestPage = lazy(() =>
  import('./pages/GuestPage').then((m) => ({ default: m.GuestPage }))
);
const StoragePage = lazy(() =>
  import('./pages/StoragePage').then((m) => ({ default: m.StoragePage }))
);
const UsersPage = lazy(() =>
  import('./pages/UsersPage').then((m) => ({ default: m.UsersPage }))
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage }))
);
const ConsolePopupPage = lazy(() =>
  import('./pages/ConsolePopupPage').then((m) => ({ default: m.ConsolePopupPage }))
);

function PageFallback() {
  return (
    <div className="flex h-64 items-center justify-center text-xs text-[var(--text-muted)]">
      Loading view...
    </div>
  );
}

function ProtectedRoutes() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-[var(--bg-app)] text-xs text-[var(--text-muted)]">
        Loading Vex...
      </div>
    );
  }

  if (!user || user.mustChangePassword) {
    return <Navigate to="/login" replace />;
  }

  return (
    <Suspense fallback={<PageFallback />}>
      <Routes>
        <Route path="/console/:clusterId/:node/:type/:vmid?" element={<ConsolePopupPage />} />
        <Route
          path="*"
          element={
            <AppShell>
              <Suspense fallback={<PageFallback />}>
                <Routes>
                  <Route path="/" element={<DashboardPage />} />
                  <Route path="/nodes/:node" element={<NodePage />} />
                  <Route path="/nodes/:node/:type/:vmid" element={<GuestPage />} />
                  <Route path="/nodes/:node/storage/:storage" element={<StoragePage />} />
                  <Route
                    path="/users"
                    element={user.role === 'admin' ? <UsersPage /> : <Navigate to="/" replace />}
                  />
                  <Route path="/settings" element={<SettingsPage />} />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </Suspense>
            </AppShell>
          }
        />
      </Routes>
    </Suspense>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <AuthProvider>
          <ClusterProvider>
            <TaskTrackerProvider>
              <BrowserRouter>
                <Routes>
                  <Route path="/login" element={<LoginPage />} />
                  <Route path="/*" element={<ProtectedRoutes />} />
                </Routes>
              </BrowserRouter>
            </TaskTrackerProvider>
          </ClusterProvider>
        </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}

export default App;
