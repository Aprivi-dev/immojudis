import type { Metadata } from "next";
import Link from "next/link";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { Breadcrumb } from "@/components/Breadcrumb";
import { HomePainting } from "@/components/home/HomePainting";
import { PageHeader } from "@/components/PageShell";
import { buttonClasses } from "@/components/ui/primitives";
import { ceilingAccessTextFromEnv } from "@/lib/fee-regime.server";
import { loginPathWithRedirect, PREPARATION_HREF } from "@/lib/navigation";
import { pageMetadata } from "@/lib/page-metadata";

const TITLE = "Comment ça marche";

export const metadata: Metadata = pageMetadata({
  path: "/comment-ca-marche",
  title: "Comment ça marche : préparer une vente",
  description:
    "Créer son compte, repérer une vente aux enchères, fixer son enchère plafond et se faire accompagner : les trois étapes d’Immojudis.",
});

const STEPS = [
  {
    painting: "cle-tendue",
    title: "Créer un compte gratuit",
    text: "Il ouvre la fiche de chaque vente (adresse, photos, occupation, visites, risques de la commune) et une alerte email hebdomadaire. Aucune carte bancaire n’est demandée.",
    links: [
      { href: loginPathWithRedirect(undefined), label: "Créer un compte" },
      { href: "/offres", label: "Voir les offres" },
    ],
  },
  {
    painting: "retable-quartier",
    title: "Repérer une vente",
    text: "Filtrez par lieu, type de vente, budget et surface, puis enregistrez une alerte sur votre secteur. Lisez le cahier des conditions de vente, qui fixe les règles, et visitez le bien.",
    links: [
      { href: "/sales", label: "Voir les ventes" },
      { href: "/annonce-exemple", label: "Voir une fiche exemple" },
    ],
  },
  {
    painting: "balance-pesee",
    title: "Fixer son enchère plafond",
    text: `Partez de la valeur estimée, puis retirez votre marge, les travaux et tous les frais. ${ceilingAccessTextFromEnv()} Au tribunal, un avocat porte ensuite vos enchères.`,
    links: [
      { href: "/simulateur-frais-encheres", label: "Simuler les frais" },
      { href: "/avocats", label: "Trouver un avocat" },
    ],
  },
] as const;

const MORE = [
  { href: PREPARATION_HREF, label: "Préparer une enchère, étape par étape" },
  {
    href: "/ventes-immobilieres-judiciaires",
    label: "Règles d’une vente au tribunal : garantie, frais, prêt, surenchère",
  },
  { href: "/couverture", label: "Couverture des données" },
] as const;

export default function Page() {
  return (
    <>
      <BreadcrumbJsonLd trail={[{ name: TITLE, path: "/comment-ca-marche" }]} />
      <main id="contenu" data-flush-footer>
        <PageHeader breadcrumb={<Breadcrumb current={TITLE} />} title={TITLE} />
        <ol
          aria-label="Les trois étapes"
          className="on-dark grid gap-x-10 gap-y-12 bg-brand-navy-soft px-(--page-gutter) py-10 lg:grid-cols-3 lg:py-14"
        >
          {STEPS.map((step, index) => (
            <li key={step.title} className="flex flex-col">
              <div className="relative aspect-3/2 [&>img]:object-cover">
                <HomePainting
                  name={step.painting}
                  alt=""
                  sizes="(min-width: 1024px) 31vw, 100vw"
                  eager={index === 0}
                />
              </div>
              <h2 className="title-item mt-6">
                {index + 1}. {step.title}
              </h2>
              <p className="mt-3 leading-relaxed text-pretty">{step.text}</p>
              <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-2 lg:mt-auto lg:pt-6">
                {step.links.map((link, linkIndex) => (
                  <Link
                    key={link.href}
                    href={link.href}
                    // Une seule action pleine sur la page : la première étape.
                    className={
                      index === 0 && linkIndex === 0
                        ? buttonClasses({ variant: "primary", size: "lg" })
                        : "text-action"
                    }
                  >
                    {link.label}
                  </Link>
                ))}
              </div>
            </li>
          ))}
        </ol>

        <div className="px-(--page-gutter) py-10 lg:py-14">
          <ul className="max-w-[46rem] border-b border-rule">
            {MORE.map((link) => (
              <li key={link.href}>
                <Link href={link.href} className="ruled-link">
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
          <p className="mt-6 max-w-[68ch] text-note leading-relaxed text-ink-soft">
            Les données et les estimations se vérifient dans les pièces officielles de la vente.
            Immojudis ne fournit pas de conseil juridique.
          </p>
        </div>
      </main>
    </>
  );
}
