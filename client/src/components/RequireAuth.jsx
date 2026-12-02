import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { ErrorState, Loading } from './States.jsx';

export default function RequireAuth({ children }) {
  const { status, reload } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <div className="p-8"><Loading label="Checking your session…" /></div>;
  if (status === 'error') return <div className="p-8"><ErrorState message="The server could not be reached." onRetry={reload} /></div>;
  if (status === 'signedOut') return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return children;
}
