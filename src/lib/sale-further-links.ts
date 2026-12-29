import { departmentIn } from "@/lib/department-grammar";
import { departmentFromCode } from "@/lib/department-pages";
import { rotatingResources } from "@/lib/resource-related";
import { atTribunalOf, hasReadableTribunalName, type TribunalPage } from "@/lib/tribunal-pages";

/** Un lien propre à la fiche, en bas de page. */
export interface SaleFurtherLink {
  href: string;
  label: string;
  hint: string;
}

/**
 * Les liens propres à une fiche, en bas de page : les ventes de son département, celles de son
 * tribunal, puis deux articles du blog. Composés sur le serveur : ni la préposition des départements
 * ni la liste des articles ne partent dans le navigateur.
 */
export function saleFurtherLinks(
  saleId: string,
  /** Le département de la vente, tel qu'il est enregistré. */
  departmentValue: string | null | undefined,
  /** La page du tribunal dont dépend la vente ; `null` : hors tribunal, ou page inconnue. */
  tribunal: TribunalPage | null,
): SaleFurtherLink[] {
  const department = departmentFromCode(departmentValue);
  return [
    ...(department
      ? [
          {
            href: department.path,
            label: `Ventes aux enchères ${departmentIn(department)}`,
            hint: "Les ventes à venir du département",
          },
        ]
      : []),
    ...(tribunal && hasReadableTribunalName(tribunal.activity)
      ? [
          {
            href: tribunal.path,
            label: `Ventes ${atTribunalOf(tribunal.activity)}`,
            hint: "Les ventes à venir de ce tribunal",
          },
        ]
      : []),
    // Différents d'une vente à l'autre : les fiches sont les pages que les moteurs explorent le plus,
    // chaque article y reçoit des liens (`rotatingResources`).
    ...rotatingResources(saleId, 2).map((article) => ({
      href: article.href,
      label: article.title,
      hint: `${article.category} · ${article.readingMinutes} min de lecture`,
    })),
  ];
}
