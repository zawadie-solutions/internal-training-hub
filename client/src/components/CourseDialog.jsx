import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import Dialog from './Dialog.jsx';
import { inputClass, labelClass, primaryButton, secondaryButton } from './ui.js';

/**
 * Create (no `course`) or edit (`course`) a course. `teams` are the teams the person may create for;
 * editing never moves a course to another team, so the team is shown as text then.
 */
export default function CourseDialog({ course, teams = [], isAdmin = false, onClose, onSaved }) {
  const [title, setTitle] = useState(course?.title ?? '');
  const [description, setDescription] = useState(course?.description ?? '');
  const [teamId, setTeamId] = useState(teams.length === 1 ? String(teams[0].id) : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const noTeam = !course && teams.length === 0;

  async function onSubmit(event) {
    event.preventDefault();
    if (!title.trim()) { setError('Enter a course title of up to 200 characters.'); return; }
    setBusy(true);
    setError('');
    try {
      const saved = course
        ? await api(`/courses/${course.id}`, { method: 'PATCH', body: { title, description } })
        : await api('/courses', { method: 'POST', body: { title, description, teamId: Number(teamId) } });
      onSaved(saved.course);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Dialog title={course ? 'Edit course' : 'New course'} onClose={onClose}>
      {noTeam ? (
        <div className="space-y-4">
          {isAdmin ? (
            <p>There are no teams yet. Create a team first (<Link to="/teams" className="font-semibold text-primary underline">Teams page</Link>).</p>
          ) : (
            <p>You do not lead a team yet, so you cannot create a course. Ask an administrator.</p>
          )}
          <div className="flex justify-end">
            <button type="button" data-autofocus onClick={onClose} className={secondaryButton}>Close</button>
          </div>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4">
          {error && <p role="alert" className="rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">{error}</p>}
          <div>
            <label htmlFor="course-title" className={labelClass}>Title</label>
            <input id="course-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required className={inputClass} />
          </div>
          <div>
            <label htmlFor="course-description" className={labelClass}>Description</label>
            <textarea id="course-description" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} rows={3} className={inputClass} />
          </div>
          {course ? (
            <p className="text-sm text-ink-soft">Team: <span className="font-semibold text-ink">{course.teamName}</span></p>
          ) : (
            <div>
              <label htmlFor="course-team" className={labelClass}>Team</label>
              <select id="course-team" value={teamId} onChange={(e) => setTeamId(e.target.value)} required className={inputClass}>
                <option value="">Choose a team</option>
                {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </div>
          )}
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" onClick={onClose} className={secondaryButton}>Cancel</button>
            <button type="submit" disabled={busy} className={primaryButton}>{busy ? 'Saving…' : 'Save course'}</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
