import { useMemo } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './auth.jsx';
import { Loading } from './components/States.jsx';
import AcceptInvite from './pages/auth/AcceptInvite.jsx';
import ForgotPassword from './pages/auth/ForgotPassword.jsx';
import Login from './pages/auth/Login.jsx';
import SetNewPassword from './pages/auth/SetNewPassword.jsx';
import { takeHashToken } from './hashToken.js';

function Reset() {
  // Decide once per navigation, so clearing a spent token does not swap the screen under the user.
  const location = useLocation();
  const token = useMemo(() => takeHashToken(), [location.key]); // eslint-disable-line react-hooks/exhaustive-deps
  return token ? <SetNewPassword /> : <ForgotPassword />;
}

/** Temporary home until Task 10 adds the app shell: keeps a signed-in user from looping back to sign-in. */
function Home() {
  const { status, user, signOut } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <main className="p-6"><Loading /></main>;
  if (status !== 'signedIn') return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return (
    <main className="p-6">
      <p>Signed in as {user.email}.</p>
      <button type="button" onClick={signOut} className="mt-4 rounded-sm bg-primary-fill px-4 py-2 font-semibold text-white">Sign out</button>
    </main>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/invite" element={<AcceptInvite />} />
      <Route path="/reset" element={<Reset />} />
      <Route path="*" element={<Home />} />
    </Routes>
  );
}
