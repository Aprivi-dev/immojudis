import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Breadcrumb } from "@/components/Breadcrumb";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { HomePainting } from "@/components/home/HomePainting";
import { buttonClasses } from "@/components/ui/primitives";
import { ceilingAccessTextFromEnv } from "@/lib/fee-regime.server";
import { loginPathWithRedirect } from "@/lib/navigation";
import { pageMetadata } from "@/lib/page-metadata";
import { FIRST_OPENED_SALE_TEXT } from "@/lib/sale-unlocks";
import { cn } from "@/lib/utils";

export const metadata: Metadata = pageMetadata({
  path: "/comment-ca-marche",
  title: "Comment ça marche : préparer une vente",
  description:
    "Créer son compte, repérer une vente aux enchères, fixer son enchère plafond et se faire accompagner : les trois étapes d’Immojudis.",
});

const STEPS = [
  {
    painting: {
      name: "cle-tendue",
      className: "lg:aspect-800/530 lg:w-[50vw] lg:max-w-[52rem]",
    },
    title: "Créez votre compte gratuit",
    text: `Le compte Découverte est gratuit et ne demande pas de carte bancaire. Il ouvre la fiche de chaque vente (adresse, photos, description, occupation, visites, risques de la commune et niveau d’écart avec le marché) et les alertes par email : un récapitulatif hebdomadaire avec le compte gratuit, quotidien avec l’offre Analyse. L’analyse complète d’une vente (pièces du dossier, estimation détaillée et ventes comparables, historique, urbanisme, rapport PDF) s’ouvre pour une vente avec le compte gratuit (${FIRST_OPENED_SALE_TEXT}) et pour toutes les ventes avec l’offre Analyse.`,
    links: [
      { href: loginPathWithRedirect(undefined), label: "Créer mon compte gratuit" },
      { href: "/offres", label: "Voir les offres" },
    ],
  },
  {
    painting: {
      name: "retable-quartier",
      className: "lg:aspect-1168/1168 lg:w-[50vw] lg:max-w-[50rem] [&>img]:object-right",
    },
    title: "Repérez vos ventes",
    text: "Cherchez par ville, département ou région, puis filtrez par type de vente (tribunal, notaire, domaine), budget et surface. Enregistrez une alerte sur votre secteur : elle vous signale les nouvelles ventes qui vous correspondent, avec la date d’audience et la mise à prix. Lisez ensuite le cahier des conditions de vente (le document qui fixe les règles de la vente), visitez le bien et comparez jusqu’à trois biens côte à côte.",
    links: [
      { href: "/sales", label: "Ouvrir le catalogue" },
      { href: "/annonce-exemple", label: "Voir une fiche exemple" },
      {
        href: "/ressources/lire-cahier-conditions-vente-preparer-visite",
        label: "Préparer la visite",
      },
    ],
  },
  {
    painting: {
      name: "balance-pesee",
      className: "lg:bottom-0 lg:aspect-592/674 lg:w-[42vw] lg:max-w-[38rem] lg:self-end",
    },
    title: "Fixez votre plafond",
    text: `Le simulateur chiffre votre enchère plafond : valeur estimée, marge, travaux, libération du bien, portage (les coûts supportés tant que le bien ne rapporte rien) et tous les frais de la vente, que vous ajustez selon votre projet. ${ceilingAccessTextFromEnv()} Fixez la limite avant l’audience, puis tenez-vous-y. Pour une vente au tribunal, un avocat du barreau compétent porte vos enchères ; pour une vente notariale ou domaniale, l’organisateur précise les conditions. Si vous gagnez, le prix et les frais se règlent dans des délais fixés par le Code ou le cahier de vente.`,
    links: [
      { href: "/annonce-exemple", label: "Essayer le simulateur" },
      { href: "/simulateur-frais-encheres", label: "Simuler les frais" },
      { href: "/avocats", label: "Trouver un avocat" },
      { href: "/ressources/jour-audience-encheres-role-avocat", label: "Le jour de l’audience" },
    ],
  },
] as const;

/** Ce qui surprend le plus souvent un débutant : quatre règles de la vente au tribunal, avec leur guide. */
const SURPRISES = [
  {
    title: "Une garantie à remettre avant l’audience",
    text: "L’avocat qui porte vos enchères se fait remettre un chèque de banque ou une caution bancaire de 10 % de la mise à prix, avec un minimum de 3 000 € (art. R. 322-41 du Code des procédures civiles d’exécution).",
    href: "/ressources/garantie-10-pourcent-cheque-banque-caution-encheres",
    label: "Le guide de la garantie",
  },
  {
    title: "Des frais en plus du prix",
    text: "Les frais de poursuite taxés par le juge, les droits de mutation et les émoluments des avocats s’ajoutent au prix d’adjudication (art. R. 322-58 du Code des procédures civiles d’exécution pour les frais taxés et les droits de mutation ; art. A. 444-191 du Code de commerce pour les émoluments).",
    href: "/ressources/frais-vente-encheres-judiciaire",
    label: "Le guide des frais",
  },
  {
    title: "Pas de condition suspensive de prêt",
    text: "En principe, la vente au tribunal ne prévoit pas de sortie en cas de refus de prêt : le prix et les frais se paient dans les deux mois de l’adjudication définitive, sinon le bien est remis en vente.",
    href: "/ressources/financer-achat-encheres-pret-delais",
    label: "Le guide du financement",
  },
  {
    title: "Une surenchère possible pendant dix jours",
    text: "Après l’adjudication, toute personne peut faire une offre supérieure d’au moins un dixième du prix principal : l’achat n’est définitif qu’à l’issue de ce délai (art. R. 322-50 et R. 322-51).",
    href: "/ressources/apres-adjudication-surenchere-paiement-titre-vente",
    label: "Le guide après l’adjudication",
  },
] as const;

export default function Page() {
  return (
    <>
      <BreadcrumbJsonLd trail={[{ name: "Comment ça marche", path: "/comment-ca-marche" }]} />
      <PageContent />
    </>
  );
}

function PageContent() {
  return (
    <main id="contenu">
      {/* La Justice tient sur les deux champs : l'en-tête et le premier aplat. */}
      <header className="relative z-1 px-(--page-gutter) pt-4 lg:min-h-[clamp(34rem,44vw,44rem)] lg:pt-8">
        <Breadcrumb current="Comment ça marche" />
        <h1 className="title-page mt-5 max-w-[6.8em] lg:mt-9">
          De l’annonce à l’audience, en&nbsp;trois étapes
        </h1>
        <p className="mt-7 max-w-[46ch] text-lg leading-relaxed text-pretty">
          Immojudis rassemble les ventes immobilières aux enchères, les explique et vous aide à
          préparer votre limite.
        </p>
        <Image
          src="/media/landing/justice-goddess.webp"
          alt=""
          width={1600}
          height={2400}
          sizes="(min-width: 1024px) 38vw, 290px"
          loading="eager"
          fetchPriority="high"
          className="pointer-events-none mx-auto mt-6 -mb-20 w-72 lg:absolute lg:top-0 lg:right-[7%] lg:m-0 lg:w-[clamp(26rem,39vw,38rem)]"
        />
      </header>

      <div className="on-dark bg-brand-navy-soft pt-24 lg:pt-[clamp(9rem,17vw,16rem)]">
        <ol aria-label="Les trois étapes">
          {STEPS.map((step, index) => (
            <li
              key={step.title}
              className="relative overflow-hidden lg:grid lg:min-h-[44rem] lg:items-center"
            >
              <div
                className={cn(
                  "relative h-72 [&>img]:object-cover lg:absolute lg:right-0 lg:h-auto lg:[mask-image:linear-gradient(90deg,transparent,#000_16%)]",
                  step.painting.className,
                )}
              >
                <HomePainting
                  name={step.painting.name}
                  alt=""
                  sizes="(min-width: 1024px) 50vw, 100vw"
                />
              </div>
              <div className="relative grid gap-x-7 gap-y-6 px-(--page-gutter) py-10 lg:w-[54%] lg:grid-cols-[clamp(6rem,12vw,10.5rem)_minmax(0,34rem)] lg:py-16">
                <span
                  aria-hidden
                  className="figure text-[clamp(96px,17vw,260px)] leading-[0.72] text-(--gilt)"
                >
                  {index + 1}
                </span>
                <div>
                  <h2 className="title-section">
                    <span className="sr-only">Étape {index + 1} : </span>
                    {step.title}
                  </h2>
                  <p className="mt-5 leading-relaxed text-pretty">{step.text}</p>
                  <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-2">
                    {step.links.map((link, linkIndex) => (
                      <Link
                        key={link.href + link.label}
                        href={link.href}
                        className={
                          linkIndex === 0
                            ? buttonClasses({ variant: "light", size: "lg" })
                            : "text-action"
                        }
                      >
                        {link.label}
                      </Link>
                    ))}
                  </div>
                </div>
              </div>
            </li>
          ))}
        </ol>
      </div>

      <section
        aria-labelledby="surprises"
        className="on-dark grid bg-ink-black lg:grid-cols-[42%_minmax(0,1fr)]"
      >
        <div className="relative min-h-80 [&>img]:object-cover [&>img]:object-[50%_30%]">
          <HomePainting name="audience-regards" alt="" sizes="(min-width: 1024px) 42vw, 100vw" />
        </div>
        <div className="px-(--page-gutter) py-14 lg:py-24 lg:pl-18">
          <h2 id="surprises" className="title-section">
            Ce qui surprend les débutants
          </h2>
          <p className="mt-6 max-w-[62ch] leading-relaxed text-ink-soft">
            Quatre règles de la vente au tribunal que l’on découvre souvent trop tard. Elles valent
            pour la saisie immobilière&nbsp;; pour une vente notariale ou domaniale, le cahier des
            charges fait foi.
          </p>
          <ul className="mt-9" aria-label="Ce qui surprend les débutants">
            {SURPRISES.map((item) => (
              <li key={item.title} className="border-t border-rule pt-6 pb-4">
                <h3 className="title-row">{item.title}</h3>
                <p className="mt-3 max-w-[68ch] text-note leading-relaxed text-ink-soft">
                  {item.text}
                </p>
                <Link href={item.href} className="text-action mt-1 text-note">
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <div className="grid gap-x-20 gap-y-12 px-(--page-gutter) py-14 lg:grid-cols-2 lg:py-22">
        <section aria-labelledby="couverture">
          <h2 id="couverture" className="title-row text-[clamp(28px,2.8vw,44px)]">
            Couverture et limites
          </h2>
          <p className="mt-5 max-w-[60ch] leading-relaxed text-ink-soft">
            Le catalogue couvre la France entière, mais la couverture varie selon les sources : un
            secteur sans résultat ne prouve pas qu’aucune vente n’y est prévue. Les données et les
            estimations sont des aides à la décision à vérifier dans les pièces officielles&nbsp;;
            Immojudis ne fournit pas de conseil juridique et aucune estimation ne garantit le
            résultat d’une vente ni un gain.
          </p>
          <Link href="/contact" className="text-action mt-2">
            Signaler une information manquante
          </Link>
        </section>
        <aside aria-labelledby="note-annuaire" data-testid="note-annuaire-avocats">
          <h2 id="note-annuaire" className="title-row text-[clamp(28px,2.8vw,44px)]">
            Note sur l’annuaire d’avocats
          </h2>
          <p className="mt-5 max-w-[60ch] leading-relaxed text-ink-soft">
            La consultation de l’annuaire est gratuite. Certains avocats rémunèrent Immojudis pour
            une mise en avant payante, signalée comme telle. La demande de mise en relation depuis
            une annonce fait partie de l’offre Analyse. Le choix de votre avocat vous appartient.
          </p>
        </aside>
      </div>
    </main>
  );
}
