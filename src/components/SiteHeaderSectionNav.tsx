"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import ChevronDown from "lucide-react/dist/esm/icons/chevron-down.js";
import {
  ariaCurrent,
  currentItem,
  linkPrefetch,
  SITE_SECTIONS,
  sectionPaths,
  type SiteLink,
  type SiteSection,
} from "@/lib/navigation";
import { cn } from "@/lib/utils";

const FOCUS_RING =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft";

/**
 * Les quatre rubriques de l'en-tête (à partir de « lg »). Chaque rubrique mène à sa page ; à côté,
 * un bouton ouvre la liste de ses pages (navigation à volets : lien et bouton distincts, sans rôle
 * de menu). Le volet se ferme à Échap, quand le focus en sort, au toucher ailleurs ou au choix
 * d'une page. Une seule rubrique est marquée courante.
 *
 * `panels` : les volets sont écrits dans le HTML, fermés (`hidden`), pour que les moteurs lisent
 * les liens de chaque rubrique ; masqués, ils ne sont ni atteignables au clavier ni préchargés
 * (`<Link>` ne précharge qu'à l'entrée dans l'écran). L'en-tête de secours (`SitePillFallback`),
 * remplacé avant d'être utilisable, ne les écrit pas : le HTML ne les porte qu'une fois.
 */
export function SectionNav({ pathname, panels }: { pathname: string | null; panels: boolean }) {
  const current = currentItem(pathname, SITE_SECTIONS, sectionPaths);
  return (
    <nav aria-label="Navigation principale" className="hidden lg:block">
      <ul className="flex items-center gap-1">
        {SITE_SECTIONS.map((section) => (
          <SectionItem
            key={section.id}
            section={section}
            pathname={pathname}
            active={section === current}
            panel={panels}
          />
        ))}
      </ul>
    </nav>
  );
}

function SectionItem({
  section,
  pathname,
  active,
  panel,
}: {
  section: SiteSection;
  pathname: string | null;
  active: boolean;
  panel: boolean;
}) {
  const [open, setOpen] = useState(false);
  const itemRef = useRef<HTMLLIElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const [main, ...others] = section.links;
  const currentLink = currentItem(pathname, section.links, (link) => [link.href]);

  // Écouté sur le document : Safari ne donne pas le focus au bouton cliqué, si bien que ni la
  // sortie du focus ni une touche pressée dans la rubrique ne suffisent à fermer le volet.
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!itemRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const focusWasInside = itemRef.current?.contains(document.activeElement) ?? false;
      setOpen(false);
      if (focusWasInside) buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  return (
    <li
      ref={itemRef}
      className="relative flex items-center"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <Link
        href={main.href}
        prefetch={linkPrefetch(main.href)}
        aria-current={ariaCurrent(pathname, main.href, active)}
        className={cn(
          "inline-flex min-h-11 items-center rounded-full px-3 text-sm font-semibold transition-colors",
          FOCUS_RING,
          active ? "bg-gold/10 text-gold-text" : "hover:bg-gold/10 hover:text-gold-text",
        )}
      >
        {section.label}
      </Link>
      {others.length > 0 ? (
        <>
          <button
            ref={buttonRef}
            type="button"
            aria-expanded={open}
            aria-controls={panel ? panelId : undefined}
            aria-label={`Pages de la rubrique ${section.label}`}
            onClick={() => setOpen((value) => !value)}
            className={cn(
              "-ml-1 inline-grid h-11 w-8 cursor-pointer place-items-center rounded-full transition-colors hover:bg-gold/10 hover:text-gold-text",
              FOCUS_RING,
            )}
          >
            <ChevronDown
              className={cn("size-4 transition-transform", open && "rotate-180")}
              aria-hidden
            />
          </button>
          {panel ? (
            <ul
              id={panelId}
              hidden={!open}
              className="absolute left-0 top-full z-[70] mt-2 w-72 rounded-lg border border-border bg-white p-1.5 text-sm text-foreground shadow-xl"
            >
              {section.links.map((link) => (
                <SectionPanelLink
                  key={link.href}
                  link={link}
                  pathname={pathname}
                  current={link === currentLink}
                  onNavigate={() => setOpen(false)}
                />
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
    </li>
  );
}

function SectionPanelLink({
  link,
  pathname,
  current,
  onNavigate,
}: {
  link: SiteLink;
  pathname: string | null;
  current: boolean;
  onNavigate: () => void;
}) {
  return (
    <li>
      <Link
        href={link.href}
        prefetch={linkPrefetch(link.href)}
        onClick={onNavigate}
        aria-current={ariaCurrent(pathname, link.href, current)}
        className={cn(
          "flex min-h-11 items-center rounded-md px-3 font-medium hover:bg-gold/10 hover:text-gold-text",
          FOCUS_RING,
          current && "text-gold-text",
        )}
      >
        {link.label}
      </Link>
    </li>
  );
}
