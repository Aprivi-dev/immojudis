/**
 * Une plage sur une échelle, en trois rangées de points : la plage pleine, le reste atténué, un repère or.
 * Positions en % de la largeur. Décorative : les montants sont toujours écrits à côté.
 */
export function PointRange({
  from,
  to,
  mark,
  markTitle,
  className = "",
}: {
  from: number;
  to: number;
  /** Repère (médiane), seulement quand il est connu. */
  mark: number | null;
  /** Infobulle du repère. */
  markTitle?: string;
  className?: string;
}) {
  const percent = (value: number) => Math.min(100, Math.max(0, value));
  return (
    <div className={`relative h-[27px] ${className}`} aria-hidden>
      <span className="absolute inset-0 bg-brand-navy/25 [mask:var(--point-rows)]" />
      <span
        className="absolute inset-y-0 bg-brand-navy [mask:var(--point-rows)]"
        style={{ left: `${percent(from)}%`, right: `${100 - percent(to)}%` }}
      />
      {mark != null ? (
        <span
          className="absolute -inset-y-1 w-[9px] -translate-x-1/2 bg-gold"
          style={{ left: `${percent(mark)}%` }}
          title={markTitle}
        />
      ) : null}
    </div>
  );
}
