import Link from "next/link";
import { Card } from "@/components/ui/primitives";
import { topCities, type DepartmentRef, type DepartmentSale } from "@/lib/department-pages";
import { formatNumber } from "@/lib/format";
import { LAWYER_RANKING_HREF, LAWYER_RANKING_LINK_LABEL } from "@/lib/lawyer-placement-label";
import type { PublicTribunalActivity } from "@/lib/public-tribunal-activity";
import {
  atTribunalPhrase,
  showsTribunalBiddingGuide,
  tribunalNameInSentence,
} from "@/lib/tribunal-pages";

/** Communes nommées au plus ; les autres sont comptées (« et 3 autres communes »). */
const CITIES_SHOWN = 5;

const GUARANTEE_ARTICLE_HREF = "/ressources/garantie-10-pourcent-cheque-banque-caution-encheres";

// Espaces insécables : la règle `no-irregular-whitespace` les refuse écrites telles quelles en JSX.
const NBSP = "\u00a0";
const NARROW_NBSP = "\u202f";

/** L'annuaire des avocats proposé par le bloc, et ce sur quoi il est filtré. */
export type TribunalLawyersLink = { href: string; scope: "bar" | "department" | "all" };

/**
 * Communes des ventes listées, de la plus présente à la moins présente ; le nombre de ventes n'est
 * écrit que pour une commune qui en a plusieurs. `null` sans vente, ou quand une vente listée n'a
 * pas de commune connue : la phrase parle de toutes les ventes listées.
 */
function upcomingCitiesSentence(sales: readonly DepartmentSale[], partial: boolean): string | null {
  const cities = topCities(sales, sales.length);
  const located = cities.reduce((sum, { count }) => sum + count, 0);
  const [first] = cities;
  if (!first || located < sales.length) return null;
  if (sales.length === 1) {
    return `Commune de la prochaine vente dans le catalogue Immojudis : ${first.city}.`;
  }
  const which = partial
    ? `des ${formatNumber(sales.length)} prochaines ventes`
    : "des prochaines ventes";
  if (cities.length === 1) return `Commune ${which} dans le catalogue Immojudis : ${first.city}.`;
  const named = cities
    .slice(0, CITIES_SHOWN)
    .map(({ city, count }) => (count > 1 ? `${city} (${formatNumber(count)})` : city))
    .join(", ");
  const others = cities.length - CITIES_SHOWN;
  const rest =
    others > 0
      ? ` et ${formatNumber(others)} ${others > 1 ? "autres communes" : "autre commune"}`
      : "";
  return `Communes ${which} dans le catalogue Immojudis : ${named}${rest}.`;
}

/**
 * Bloc « Enchérir devant ce tribunal » de la page d'un tribunal : repères généraux (l'avocat, la
 * garantie, l'audience) nommant le tribunal, et les communes de ses prochaines ventes. Texte relu
 * juridiquement : il se modifie avec la même relecture. Rien n'est affiché quand ces repères ne
 * décrivent pas le tribunal (`showsTribunalBiddingGuide`).
 */
export function TribunalBidding({
  tribunal,
  lawyers,
  department,
  sales,
  partial,
}: {
  tribunal: Pick<PublicTribunalActivity, "code" | "name" | "searchName" | "department">;
  lawyers: TribunalLawyersLink;
  department: DepartmentRef | null;
  sales: readonly DepartmentSale[];
  /** Vrai quand la liste ne contient qu'une partie des ventes à venir. */
  partial: boolean;
}) {
  if (!showsTribunalBiddingGuide(tribunal)) return null;
  const cities = upcomingCitiesSentence(sales, partial);
  const lawyersLabel =
    lawyers.scope === "bar"
      ? "Trouver un avocat de ce barreau dans l’annuaire"
      : lawyers.scope === "department" && department
        ? `Trouver un avocat dans l’annuaire (${department.name})`
        : "Trouver un avocat dans l’annuaire";

  return (
    <Card as="section" aria-labelledby="encherir">
      <h2 id="encherir" className="font-display text-2xl font-semibold">
        Enchérir devant ce tribunal
      </h2>
      <p className="mt-3 text-ink-soft">
        Repères généraux pour une vente {atTribunalPhrase(tribunal)}. Les conditions propres à
        chaque vente figurent dans son cahier des conditions de vente, à lire avec votre avocat.
      </p>

      <h3 className="mt-5 font-semibold">Un avocat enchérit pour vous</h3>
      <p className="mt-2">
        Vous ne portez pas les enchères vous-même : un avocat inscrit au barreau{" "}
        {lawyers.scope === "bar" ? `du ${tribunalNameInSentence(tribunal)}` : "de ce tribunal"} le
        fait pour vous. Il ne peut être porteur que d’un seul mandat (art.{NBSP}R. 322-40 du Code
        des procédures civiles d’exécution) : demandez-lui tôt s’il est disponible pour la vente qui
        vous intéresse.
      </p>
      <p className="mt-2">
        <Link href={lawyers.href} className="font-semibold text-gold-text underline">
          {lawyersLabel}
        </Link>
      </p>
      <p className="mt-2 text-sm text-ink-soft">
        Les avocats mis en avant dans l’annuaire (offre payante ou essai gratuit de cette offre) y
        sont signalés «{NBSP}Publicité{NBSP}» et affichés à part. Cette mise en avant n’est ni une
        note ni un avis sur l’avocat. Le choix de votre avocat vous appartient.{" "}
        <Link href={LAWYER_RANKING_HREF} className="font-semibold text-gold-text underline">
          {LAWYER_RANKING_LINK_LABEL}
        </Link>
      </p>

      <h3 className="mt-5 font-semibold">La garantie à remettre avant les enchères</h3>
      <p className="mt-2">
        Avant de porter vos enchères, votre avocat se fait remettre une garantie : 10{NBSP}% de la
        mise à prix (le prix de départ des enchères), jamais moins de 3{NARROW_NBSP}000{NBSP}€. Elle
        prend la forme d’un chèque de banque ou d’une caution bancaire irrévocable (art.{NBSP}R.
        322-41). En pratique, il vous demande de la lui remettre avant l’audience, à la date qu’il
        fixe. Le bénéficiaire du chèque, le montant exact et la forme acceptée se vérifient dans le
        cahier des conditions de vente, avec votre avocat. La fiche de chaque vente indique le
        montant calculé quand c’est possible : c’est un repère, à confirmer de la même façon.
      </p>
      <p className="mt-2">
        <Link href={GUARANTEE_ARTICLE_HREF} className="font-semibold text-gold-text underline">
          Garantie de 10{NBSP}% : chèque de banque ou caution ?
        </Link>
      </p>

      <h3 className="mt-5 font-semibold">L’audience et le greffe</h3>
      <p className="mt-2">
        Les enchères ont lieu à l’audience du juge. Elle est publique : vous pouvez assister à une
        audience de vente avant d’enchérir. La date, l’heure et le lieu figurent dans l’avis de
        vente publié avant l’audience (en saisie immobilière : art.{NBSP}L. 322-5 et R. 322-31). Une
        vente peut être reportée ou retirée : faites confirmer la date par votre avocat, par
        l’avocat qui poursuit la vente ou par le greffe avant de vous déplacer. Le cahier des
        conditions de vente se consulte en principe au greffe du tribunal ou au cabinet de l’avocat
        qui poursuit la vente ; l’avis de vente indique où (en saisie immobilière : art.{NBSP}R.
        322-11).
      </p>

      {cities ? <p className="mt-5">{cities}</p> : null}

      <p className="mt-5 text-sm text-ink-soft">
        Ces repères reprennent les règles de la saisie immobilière (Code des procédures civiles
        d’exécution). Pour une licitation ou une liquidation judiciaire vendue à l’audience, une
        partie de ces règles s’applique par renvoi, dont celles sur l’avocat et la garantie (art.
        {NBSP}1278 du Code de procédure civile ; art.{NBSP}L. 642-18 et R. 642-29-2 du Code de
        commerce), mais pas toutes. En licitation, le document de la vente s’appelle le cahier des
        charges. Les montants, la forme de la garantie et les modalités de chaque vente se vérifient
        dans son cahier, avec votre avocat. Ces repères généraux ne remplacent pas l’avis d’un
        avocat sur une vente donnée.
      </p>
    </Card>
  );
}
