import Link from "next/link";
import { cn } from "@/lib/utils";

/** Fil d'Ariane visible : « Accueil / … / page en cours ». Ses données structurées sont `BreadcrumbJsonLd`. */
export function Breadcrumb({
  trail = [],
  current,
  className,
}: {
  /** Pages entre l'accueil et la page en cours. */
  trail?: readonly { label: string; href: string }[];
  current: string;
  className?: string;
}) {
  return (
    <nav aria-label="Fil d’Ariane" className={cn("text-sm text-ink-soft", className)}>
      <ol className="flex flex-wrap items-center gap-x-2.5">
        {[{ label: "Accueil", href: "/" }, ...trail].map(({ label, href }) => (
          <li key={href} className="flex items-center gap-x-2.5">
            <Link
              href={href}
              className="inline-flex min-h-11 items-center underline-offset-4 hover:underline"
            >
              {label}
            </Link>
            <span aria-hidden className="opacity-50">
              /
            </span>
          </li>
        ))}
        <li aria-current="page">{current}</li>
      </ol>
    </nav>
  );
}
