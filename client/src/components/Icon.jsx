/** Decorative by default. Pass `label` when the icon alone carries meaning. */
export default function Icon({ name, label, className = '' }) {
  return (
    <span
      className={`material-symbols-outlined ${className}`}
      aria-hidden={label ? undefined : 'true'}
      role={label ? 'img' : undefined}
      aria-label={label}
    >
      {name}
    </span>
  );
}
