import { Link } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { EmptyState } from '../components/States.jsx';
import { firstName } from '../roles.js';

export default function Home() {
  const { user } = useAuth();
  return (
    <>
      <h1 className="mb-6 text-3xl font-bold tracking-tight">Welcome, {firstName(user)}</h1>
      <EmptyState title="Nothing assigned yet" text="Find your team's training under Courses."
        action={<Link to="/courses" className="font-semibold text-primary underline">Go to Courses</Link>} />
    </>
  );
}
