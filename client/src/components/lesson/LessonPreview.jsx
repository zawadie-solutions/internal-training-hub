import { card } from '../ui.js';
import { ScreenshotList, SopList } from './MaterialLists.jsx';
import PlayerArea from './PlayerArea.jsx';

const fileHref = (id) => `/api/materials/${id}/download`;

/** Who sees this version (FR-PUB-01): learners see only the published one. */
function previewNote(status) {
  if (status === 'archived') return 'This is an archived version. Learners cannot see it.';
  const looks = 'This is how the lesson looks to learners.';
  return status === 'published' ? looks : `${looks} Only this team's leads and administrators can see a draft.`;
}

/** The Preview tab: the lesson as learners will see it (no coach panel in V1). */
export default function LessonPreview({ lesson, version }) {
  const byPosition = (a, b) => a.position - b.position || a.id - b.id;
  // The course's SOPs first, then any that belong to this lesson alone.
  const sops = [...(version.courseMaterials ?? []), ...version.materials.filter((m) => m.type === 'sop').sort(byPosition)];
  const shots = version.materials.filter((m) => m.type === 'screenshot').sort(byPosition);

  return (
    <div className="space-y-6">
      <p className="rounded-sm border border-line bg-surface-low px-3 py-2 text-ink-soft">{previewNote(version.status)}</p>

      {version.video && (
        <PlayerArea key={version.id} path={`/lessons/${lesson.id}/playback?versionId=${version.id}`} ready={version.video.status === 'ready'}
          title={version.title} notReadyText="It is still being processed, or it failed. The Edit tab shows the status." />
      )}

      <article className={card}>
        <h2 className="break-words text-2xl font-bold tracking-tight">{version.title}</h2>
        {version.summary && <p className="mt-2 whitespace-pre-line break-words text-ink-soft">{version.summary}</p>}
      </article>

      <SopList sops={sops} href={fileHref} />
      <ScreenshotList shots={shots} href={fileHref} />
    </div>
  );
}
