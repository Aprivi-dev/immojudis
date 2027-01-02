"use client";

import type { ReactNode } from "react";
import { createFileRoute, Link } from "@/lib/router-compat";
import {
  LEGAL_DOCUMENTS,
  legalValue,
  legalPublisherConfigurationStatus,
  publicLegalPublisher,
  SUPABASE_HOSTING_PROVIDER,
  VERCEL_HOSTING_PROVIDER,
} from "@/lib/legal-documents";
import { WITHDRAWAL_PAGE_LINK } from "@/lib/navigation";

export const Route = createFileRoute("/legal")({
  head: () => ({
    meta: [
      { title: "Mentions légales — Immojudis" },
      { name: "description", content: "Mentions légales de la plateforme Immojudis." },
    ],
  }),
  component: LegalPage,
});

export function LegalPage() {
  const publisher = publicLegalPublisher();
  const identityComplete = legalPublisherConfigurationStatus(publisher).ready;

  return (
    <main className="liquid-page min-h-screen px-4 py-10 text-foreground sm:px-6">
      <div className="mx-auto max-w-4xl">
        <header className="glass-shell rounded-lg p-6 sm:p-8">
          <div className="text-[11px] font-semibold uppercase tracking-[0.28em] text-gold">
            Informations de l’éditeur
          </div>
          <h1 className="mt-4 font-display text-4xl leading-tight text-foreground sm:text-5xl">
            Mentions légales
          </h1>
          <p className="mt-4 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            Version {LEGAL_DOCUMENTS.legal.version}, en vigueur le{" "}
            {LEGAL_DOCUMENTS.legal.effectiveDate}.
          </p>
        </header>

        {!identityComplete ? (
          <div
            role="status"
            className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-5 text-sm leading-relaxed text-amber-950"
          >
            Les informations d’identification de l’éditeur ne sont pas encore toutes publiées. Par
            précaution, le paiement est suspendu tant que cette configuration n’est pas complète et
            validée.
          </div>
        ) : null}

        <div className="mt-6 space-y-4 text-sm leading-relaxed text-muted-foreground">
          <LegalSection title="Éditeur et responsable de publication">
            <dl className="grid gap-2 sm:grid-cols-[12rem_minmax(0,1fr)]">
              <LegalField label="Éditeur" value={legalValue(publisher.entityName)} />
              <LegalField label="Forme juridique" value={legalValue(publisher.legalForm)} />
              <LegalField
                label="Capital social"
                value={legalValue(publisher.capital, "Non applicable ou à renseigner")}
              />
              <LegalField label="Siège" value={legalValue(publisher.address)} />
              <LegalField label="Immatriculation" value={legalValue(publisher.registration)} />
              <LegalField
                label="TVA intracommunautaire"
                value={legalValue(publisher.vatNumber, "Non applicable ou à renseigner")}
              />
              <LegalField
                label="Directeur de publication"
                value={legalValue(publisher.publicationDirector)}
              />
              <LegalField label="Email" value={legalValue(publisher.contactEmail)} />
              <LegalField label="Téléphone" value={legalValue(publisher.contactPhone)} />
            </dl>
          </LegalSection>

          <LegalSection title="Hébergement">
            <p>
              <HostingProvider provider={VERCEL_HOSTING_PROVIDER} />
            </p>
            <p className="mt-3">
              Base de données et fichiers : <HostingProvider provider={SUPABASE_HOSTING_PROVIDER} />{" "}
              Données hébergées dans l’Union européenne (Irlande).
            </p>
          </LegalSection>

          <LegalSection title="Objet du service et sources">
            <p>
              Immojudis est une interface de consultation et d’aide à la décision relative aux
              ventes immobilières, notamment judiciaires. Les informations proviennent de sources
              publiques ou partenaires et peuvent être rapprochées ou enrichies automatiquement. Les
              pièces officielles, le cahier des conditions de vente, les diagnostics, la visite et
              les informations du professionnel poursuivant restent les références à vérifier.
            </p>
          </LegalSection>

          <LegalSection title="Estimations, rapports et responsabilité">
            <p>
              Les scores, le repère « Pépite », comparables DVF, fourchettes de valeur, prix
              probables, rendements, analyses de risques, enchères plafond et offres plafond
              estimées sont des aides à la lecture fondées sur les données disponibles au moment du
              calcul. Ils ne constituent ni un conseil juridique ou financier, ni une recommandation
              d’acheter ou d’enchérir, ni une expertise immobilière, ni une garantie de prix, de
              rentabilité, de financement, d’adjudication ou de revente.
            </p>
            <p className="mt-3">
              Le repère « Pépite » est calculé automatiquement par Immojudis sur des critères
              publics. Aucune rémunération ne peut l’obtenir ni l’améliorer, y compris celle des
              cabinets d’avocats qui achètent une mise en avant ou des organisateurs, vendeurs et
              professionnels qui publient des annonces. Une enchère ou une offre plafond est une
              hypothèse, pas un résultat.
            </p>
          </LegalSection>

          {/*
            Garder les mentions « ANIL » (carte des loyers) et « zone tendue » de la liste ci-dessous : le lot loyers
            ANIL et zones tendues est fusionné dans la même mise en production que le contrôle du risque d'inondation
            (Géorisques, Géoportail de l'urbanisme). Retirer ces deux lignes laisserait des données réutilisées sans
            leur mention de source.
          */}
          <LegalSection title="Données publiques réutilisées">
            <p>
              Immojudis réutilise des données publiques, dont les mentions de source sont affichées
              avec les résultats qui en proviennent :
            </p>
            <ul className="mt-3 list-disc space-y-2 pl-5">
              <li>
                Géorisques (ministère de la Transition écologique, BRGM) : cartographie des
                territoires à risque important d’inondation (TRI), argiles, cavités, mouvements de
                terrain, sites et sols pollués, et risques recensés par commune, Licence Ouverte 2.0
                ;
              </li>
              <li>
                Géoportail de l’urbanisme (IGN), via l’API Carto : servitudes d’utilité publique PM1
                (plans de prévention des risques naturels prévisibles), autres servitudes, zonages
                d’urbanisme, prescriptions et périmètres d’information, Licence Ouverte 2.0 ;
              </li>
              <li>
                Cadastre (direction générale des Finances publiques), diffusé par l’IGN (Parcellaire
                Express, API Carto) : références, surfaces et contours des parcelles, Licence
                Ouverte 2.0 ;
              </li>
              <li>
                BD TOPO (IGN) : bâtiments, avec année de construction, niveaux, logements et
                matériaux issus des fichiers fonciers de la direction générale des Finances
                publiques, Licence Ouverte 2.0 ;
              </li>
              <li>
                Photographies aériennes (IGN) : vues récentes et anciennes des parcelles, Licence
                Ouverte 2.0 ;
              </li>
              <li>
                Demandes de valeurs foncières (DVF), direction générale des Finances publiques :
                ventes immobilières passées servant aux estimations, Licence Ouverte 2.0 ;
              </li>
              <li>
                ADEME : diagnostics de performance énergétique des logements existants, Licence
                Ouverte 2.0 ;
              </li>
              <li>
                Carte des loyers de l’Agence nationale pour l’information sur le logement (ANIL) : «
                Estimations ANIL, à partir des données du Groupe SeLoger et de leboncoin », Licence
                Ouverte 2.0 ;
              </li>
              <li>
                Zonage des communes en zone tendue, ministère de la Transition écologique, Licence
                Ouverte 2.0.
              </li>
            </ul>
            <p className="mt-3">
              Ces mentions ne signifient pas que ces organismes cautionnent les services
              d’Immojudis. Ces données sont des aides à la lecture, sans valeur d’expertise : elles
              ne remplacent ni les diagnostics, ni l’état des risques annexé au cahier des
              conditions de vente, ni la lecture des pièces officielles.
            </p>
          </LegalSection>

          <LegalSection title="Mise en relation avec un avocat">
            <p>
              La mise en relation ne remplace pas le libre choix de votre avocat, ne crée pas de
              mandat et ne constitue pas une validation juridique du dossier. Les conditions
              d’intervention et honoraires relèvent exclusivement de l’accord conclu avec l’avocat
              choisi. La mise en relation ne dépend pas du repère « Pépite » : elle n’en est ni une
              condition ni une conséquence.
            </p>
          </LegalSection>

          <LegalSection title="Propriété intellectuelle et réutilisation">
            <p>
              La marque, l’interface, les textes originaux, rapports et éléments graphiques
              d’Immojudis sont protégés. Les sources tierces conservent leurs droits et sont citées
              dans les fiches lorsque disponibles. Les exports ne peuvent faire l’objet d’une
              extraction massive, d’une redistribution ou d’une présentation trompeuse sans
              autorisation.
            </p>
          </LegalSection>

          <LegalSection title="Documents contractuels et données personnelles">
            <p>
              Consultez les{" "}
              <Link to="/conditions-generales" className="text-gold underline">
                conditions générales
              </Link>{" "}
              et la{" "}
              <Link to="/privacy" className="text-gold underline">
                politique de confidentialité
              </Link>
              . Les demandes relatives aux données personnelles peuvent être déposées depuis
              l’espace{" "}
              <Link to="/mes-droits" className="text-gold underline">
                Mes droits
              </Link>
              . Pour vous rétracter d’un contrat, utilisez «{" "}
              <Link to={WITHDRAWAL_PAGE_LINK.href} className="text-gold underline">
                {WITHDRAWAL_PAGE_LINK.label}
              </Link>{" "}
              ».
            </p>
          </LegalSection>
        </div>
      </div>
    </main>
  );
}

function LegalSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="liquid-panel-soft rounded-lg p-5">
      <h2 className="text-base font-semibold text-foreground">{title}</h2>
      <div className="mt-2">{children}</div>
    </section>
  );
}

function HostingProvider({
  provider: { name, address, website },
}: {
  provider: typeof VERCEL_HOSTING_PROVIDER | typeof SUPABASE_HOSTING_PROVIDER;
}) {
  return (
    <>
      {name}, {address}. Site :{" "}
      <a className="text-gold underline" href={website} target="_blank" rel="noreferrer">
        {new URL(website).hostname}
      </a>
      .
    </>
  );
}

function LegalField({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="font-semibold text-foreground">{label}</dt>
      <dd>{value}</dd>
    </>
  );
}
