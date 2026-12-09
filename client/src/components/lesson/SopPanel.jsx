import SopSection from '../SopSection.jsx';
import { card } from '../ui.js';

/** Step 2 of an SOP lesson: the one document of this version (FR-DOC-01). Only a draft can change. */
export default function SopPanel({ version, onChanged }) {
  const isDraft = version.status === 'draft';
  const sops = version.materials.filter((m) => m.type === 'sop');
  return (
    <section aria-labelledby="sop-heading" className={`${card} space-y-4`}>
      <div className="flex flex-wrap items-center gap-3">
        <span className="rounded-sm bg-surface-high px-2 py-0.5 text-xs font-bold">Step 2</span>
        <h2 id="sop-heading" className="text-lg font-bold">SOP document</h2>
        {!isDraft && <span className="text-ink-soft">Read-only: only a draft can change.</span>}
      </div>
      <SopSection sops={sops} uploadPath={isDraft ? `/materials/for-version/${version.id}` : null} canDelete={isDraft} onChanged={onChanged} />
    </section>
  );
}
