import { Suspense, lazy } from 'react';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { Login } from '@/pages/Login';
import { BrandMark } from '@/components/ui/BrandMark';
import './i18n';
import './App.css';

const StoreApp = lazy(() => import('./StoreApp'));

function Loading() {
  return (
    <div
      role="status"
      aria-label="Loading Fatora ERP"
      className="min-h-screen flex flex-col items-center justify-center gap-4 bg-background text-foreground p-4"
    >
      <BrandMark variant="app-badge" className="w-16 h-16 rounded-2xl p-2" />
      <div className="animate-spin w-7 h-7 border-3 border-primary border-t-transparent rounded-full" />
    </div>
  );
}

function AuthGate() {
  const { user, loading, isPasswordRecovery } = useAuth();
  if (loading) return <Loading />;
  if (!user || isPasswordRecovery) return <Login />;
  return (
    <Suspense fallback={<Loading />}>
      <StoreApp key={JSON.stringify([user.teamId, user.id])} />
    </Suspense>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AuthGate />
    </AuthProvider>
  );
}
