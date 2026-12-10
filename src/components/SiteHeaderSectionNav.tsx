"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import ChevronDown from "lucide-react/dist/esm/icons/chevron-down.js";
import {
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
 */
export function SectionNav({ pathname }: { pathname: string | null }) {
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
}: {
  section: SiteSection;
  pathname: string | null;
  active: boolean;
}) {
  const [open, setOpen] = useState(false);
  const itemRef = useRef<HTMLLIElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const [main, ...others] = section.links;
  const currentLink = currentItem(pathname, section.links, (link) => [link.href]);

  // Safari ne donne pas le focus au bouton cliqué : la sortie du focus ne suffit pas à fermer.
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!itemRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);

  return (
    <li
      ref={itemRef}
      className="relative flex items-center"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        setOpen(false);
        buttonRef.current?.focus();
      }}
    >
      <Link
        href={main.href}
        prefetch={linkPrefetch(main.href)}
        aria-current={active ? "page" : undefined}
        className={cn(
          "rounded-full px-3 py-2 text-sm font-semibold transition-colors",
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
            aria-controls={open ? panelId : undefined}
            aria-label={`Pages de la rubrique ${section.label}`}
            onClick={() => setOpen((value) => !value)}
            className={cn(
              "-ml-1 inline-grid size-8 cursor-pointer place-items-center rounded-full transition-colors hover:bg-gold/10 hover:text-gold-text",
              FOCUS_RING,
            )}
          >
            <ChevronDown
              className={cn("size-4 transition-transform", open && "rotate-180")}
              aria-hidden
            />
          </button>
          {open ? (
            <ul
              id={panelId}
              className="absolute left-0 top-full z-[70] mt-2 w-72 rounded-lg border border-border bg-white p-1.5 text-sm text-foreground shadow-xl"
            >
              {section.links.map((link) => (
                <SectionPanelLink
                  key={link.href}
                  link={link}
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
  current,
  onNavigate,
}: {
  link: SiteLink;
  current: boolean;
  onNavigate: () => void;
}) {
  return (
    <li>
      <Link
        href={link.href}
        prefetch={linkPrefetch(link.href)}
        onClick={onNavigate}
        aria-current={current ? "page" : undefined}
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
