import Icon from '../Icon.jsx';

/** "Video" or "SOP", with an icon, so that the kind is told in words. */
export default function KindWord({ kind }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs font-semibold text-ink-soft">
      <Icon name={kind === 'sop' ? 'description' : 'play_circle'} className="!text-base" />{kind === 'sop' ? 'SOP' : 'Video'}
    </span>
  );
}
