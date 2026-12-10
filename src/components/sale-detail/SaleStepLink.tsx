import Link from "next/link";
import ChevronLeft from "lucide-react/dist/esm/icons/chevron-left.js";
import ChevronRight from "lucide-react/dist/esm/icons/chevron-right.js";

/**
 * Flèche « précédente » ou « suivante » des bandeaux de la fiche (même audience, même recherche) :
 * un lien, ou, sans `target`, la même case grisée et muette, pour que le repère placé entre les deux
 * flèches ne bouge pas d'une fiche à l'autre. Sans état : rendue par le serveur (audience) comme
 * dans le navigateur (recherche).
 */
export function SaleStepLink({
  direction,
  target,
  className,
  linkClassName,
  word,
  prefetch,
}: {
  direction: "previous" | "next";
  /** Adresse et nom accessible du lien ; absent en bout de liste : la case grisée. */
  target: { href: string; label: string } | undefined;
  /** Forme de la case, commune au lien et à la case grisée. */
  className: string;
  /** Couleur, survol et contour de focus du lien. */
  linkClassName: string;
  /** Mot affiché à côté de la flèche à partir de `sm` ; sans lui, la flèche seule. */
  word?: string;
  prefetch?: false;
}) {
  const previous = direction === "previous";
  const Icon = previous ? ChevronLeft : ChevronRight;
  const content = (
    <>
      {previous ? <Icon className="h-5 w-5" aria-hidden /> : null}
      {word ? <span className="hidden sm:inline">{word}</span> : null}
      {previous ? null : <Icon className="h-5 w-5" aria-hidden />}
    </>
  );
  if (!target) {
    return (
      <span className={`${className} text-ink-soft opacity-40`} aria-hidden>
        {content}
      </span>
    );
  }
  return (
    <Link
      href={target.href}
      prefetch={prefetch}
      className={`${className} ${linkClassName}`}
      aria-label={target.label}
    >
      {content}
    </Link>
  );
}
