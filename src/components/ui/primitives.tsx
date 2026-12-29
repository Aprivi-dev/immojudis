import type { ComponentProps, ElementType, ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Primitives du système visuel Immojudis : Card, Eyebrow, Button, Badge, Notice,
 * PageTitle et PageShell. Elles ne portent que des jetons (voir src/styles.css), jamais de
 * couleur codée en dur.
 */

// ── Eyebrow ───────────────────────────────────────────────────────────────

export function Eyebrow({ className, ...props }: ComponentProps<"p">) {
  return <p className={cn("text-xs font-semibold text-gold-text", className)} {...props} />;
}

// ── Card ──────────────────────────────────────────────────────────────────

type CardProps<T extends ElementType> = {
  as?: T;
  padded?: boolean;
  interactive?: boolean;
} & Omit<ComponentProps<T>, "as">;

export function Card<T extends ElementType = "div">({
  as,
  padded = true,
  interactive = false,
  className,
  ...props
}: CardProps<T>) {
  const Component: ElementType = as ?? "div";
  return (
    <Component
      className={cn(
        "rounded-lg border border-line bg-white text-foreground",
        padded && "p-4 sm:p-5",
        interactive && "transition-colors hover:border-gold",
        className,
      )}
      {...props}
    />
  );
}

// ── Button ────────────────────────────────────────────────────────────────

export type ButtonVariant = "primary" | "light" | "secondary" | "dark" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  // Bouton principal : pilule presque noire, comme sur l'accueil (refonte du 24/11/2026) ; la
  // terracotta reste au décor et aux accents. Ivoire sur un aplat sombre (`.on-dark`).
  primary:
    "bg-ink-black text-white hover:bg-brand-navy in-[.on-dark]:bg-surface in-[.on-dark]:text-ink-black in-[.on-dark]:hover:bg-gold-light",
  // Le bouton principal posé sur un aplat bordeaux ou noir (`.on-dark`).
  light: "bg-surface text-ink-black hover:bg-gold-light",
  secondary:
    "border border-brand-navy/70 text-brand-navy hover:border-brand-navy hover:bg-surface in-[.on-dark]:hover:bg-surface/15",
  dark: "bg-ink-black text-white hover:bg-brand-navy",
  ghost: "text-brand-navy hover:bg-surface-tint",
  danger: "border border-danger bg-white text-danger hover:bg-danger-tint",
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  sm: "min-h-9 px-4 text-xs",
  md: "min-h-11 px-5 text-sm",
  lg: "min-h-12 px-7 text-base",
};

/** Classes d'un bouton, utilisables aussi sur un lien (`<Link className={buttonClasses()}>`). */
export function buttonClasses({
  variant = "secondary",
  size = "md",
  className,
}: { variant?: ButtonVariant; size?: ButtonSize; className?: string } = {}) {
  return cn(
    "inline-flex cursor-pointer items-center justify-center gap-2 rounded-full py-2 font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft disabled:cursor-not-allowed disabled:border-line disabled:bg-surface-tint disabled:text-ink-soft in-[.on-dark]:disabled:bg-surface/15 in-[.on-dark]:disabled:text-ink-soft",
    BUTTON_VARIANTS[variant],
    BUTTON_SIZES[size],
    className,
  );
}

/**
 * Boutons de la barre du site (en-tête et ses menus) : `primary` pour l'action principale, `outline`
 * avec un cadre (« Mon compte »), `quiet` sans cadre (« Connexion »).
 *
 * Rangées ici, elles font aussi importer ce module par l'en-tête, donc par le JavaScript commun :
 * sinon Turbopack recopie tout le module dans le fichier de chaque page qui s'en sert (mesuré : 23
 * copies de 3 Ko).
 */
type HeaderButtonVariant = "primary" | "outline" | "quiet";

const HEADER_BUTTON_VARIANTS: Record<HeaderButtonVariant, string> = {
  primary: "bg-brand-navy text-white hover:bg-brand-navy-soft",
  outline: "border border-border bg-white text-foreground hover:border-gold hover:bg-gold/10",
  quiet: "text-foreground hover:bg-gold/10 hover:text-gold-text",
};

export function headerButtonClasses(variant: HeaderButtonVariant, className?: string) {
  return cn(
    "inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-full px-3 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft active:scale-[0.98]",
    HEADER_BUTTON_VARIANTS[variant],
    className,
  );
}

export function Button({
  variant,
  size,
  className,
  type = "button",
  ...props
}: ComponentProps<"button"> & { variant?: ButtonVariant; size?: ButtonSize }) {
  return <button type={type} className={buttonClasses({ variant, size, className })} {...props} />;
}

// ── Badge ─────────────────────────────────────────────────────────────────

/**
 * Tons des pastilles (docs/design/fondations.md) : la couleur ne marque que ce qui demande
 * l'attention. `neutral` pour une information (type de vente), `danger` pour l'urgent (vente
 * aujourd'hui), `warning` pour ce qui est à surveiller (échéance proche, point à vérifier),
 * `success` pour une donnée confirmée, `info` pour une aide. Deux pastilles au plus par carte, et
 * toujours un libellé : la couleur seule ne porte jamais l'information.
 */
export type BadgeTone = "neutral" | "gold" | "success" | "warning" | "danger" | "info" | "pepite";

const BADGE_TONES: Record<BadgeTone, string> = {
  neutral: "border-line bg-white text-brand-navy",
  gold: "border-gold/40 bg-gold/10 text-gold-text",
  success: "border-success/25 bg-success-tint text-success",
  warning: "border-warning/25 bg-warning-tint text-warning",
  danger: "border-danger/25 bg-danger-tint text-danger",
  info: "border-info/25 bg-info-tint text-info",
  // « Pépite » : pastille blanche opaque, bordure et logo or : elle se distingue du fond or plein de « Débloquée »
  // et de l'encart « Sponsorisé » (docs/design/fondations.md).
  pepite: "border-gold bg-white text-gold-text",
};

export function Badge({
  tone = "neutral",
  className,
  ...props
}: ComponentProps<"span"> & { tone?: BadgeTone }) {
  // `text-caption` est ajoutée après la fusion : tailwind-merge la prend pour une couleur et la
  // retirerait devant celle du ton (la déclarer dans sa configuration coûte 1 Ko par page).
  return (
    <span
      className={`${cn(
        "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium",
        BADGE_TONES[tone],
        className,
      )} text-caption`}
      {...props}
    />
  );
}

// ── Notice ────────────────────────────────────────────────────────────────

/**
 * Bandeau d'information dans le flux (alerte, confirmation, erreur, aide), aux couleurs par rôle de
 * la charte. Remplace les bandeaux faits à la main en couleurs Tailwind brutes (ambre, émeraude,
 * rouge, bleu). Le rôle ARIA (`status`, `alert`) reste au choix de l'appelant.
 */
export type NoticeTone = "warning" | "success" | "danger" | "info";

const NOTICE_TONES: Record<NoticeTone, string> = {
  warning: "border-warning/30 bg-warning-tint text-foreground",
  success: "border-success/30 bg-success-tint text-foreground",
  danger: "border-danger/30 bg-danger-tint text-danger",
  info: "border-info/30 bg-info-tint text-foreground",
};

export function Notice({
  tone = "info",
  className,
  ...props
}: ComponentProps<"div"> & { tone?: NoticeTone }) {
  return (
    <div
      className={cn(
        "rounded-lg border px-4 py-3 text-sm leading-relaxed",
        NOTICE_TONES[tone],
        className,
      )}
      {...props}
    />
  );
}

// ── PageTitle ─────────────────────────────────────────────────────────────

/**
 * Titre de page (h1) des pages autres que l'accueil : une seule échelle sur tout le site
 * (docs/design/fondations.md : 40 px sur ordinateur), au lieu des tailles de 30 à 72 px relevées par
 * la repasse design du 07/11/2026.
 */
export function PageTitle({ className, ...props }: ComponentProps<"h1">) {
  return (
    <h1
      className={cn(
        "font-display text-[2rem] font-semibold leading-tight text-balance sm:text-[2.5rem]",
        className,
      )}
      {...props}
    />
  );
}

// ── PageShell ─────────────────────────────────────────────────────────────

const SHELL_WIDTHS = {
  narrow: "max-w-3xl",
  default: "max-w-5xl",
  wide: "max-w-6xl",
} as const;

/**
 * Mise en page commune des pages de compte. L'en-tête du site réserve déjà sa
 * hauteur : aucun décalage supérieur codé en dur.
 */
export function PageShell({
  breadcrumb,
  eyebrow,
  title,
  description,
  actions,
  width = "default",
  className,
  children,
}: {
  /** Fil d'Ariane (`<nav>`), posé au-dessus de l'en-tête de la page. */
  breadcrumb?: ReactNode;
  eyebrow?: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  width?: keyof typeof SHELL_WIDTHS;
  className?: string;
  children: ReactNode;
}) {
  return (
    <main
      id="contenu"
      className={cn("mx-auto w-full px-4 py-8 sm:px-6 sm:py-12", SHELL_WIDTHS[width], className)}
    >
      {breadcrumb}
      <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          {eyebrow ? <Eyebrow className="mb-2">{eyebrow}</Eyebrow> : null}
          <PageTitle>{title}</PageTitle>
          {description ? (
            <div className="mt-3 max-w-2xl text-base text-ink-soft">{description}</div>
          ) : null}
        </div>
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </header>
      {children}
    </main>
  );
}
