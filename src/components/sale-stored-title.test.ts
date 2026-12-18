import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Le titre stocké d'une vente (`sale.title`) est fabriqué par le pipeline ou repris de la source : il
 * peut redire un champ que la relecture IA retient (type, surface) ou ce que l'offre réserve
 * (occupation, adresse). L'interface affiche le titre court de `saleHeading` (`@/lib/sale-heading`).
 * Ce test échoue quand un fichier de `src/components` (hors administration) importe `@/lib/sale-title`
 * (`saleDisplayTitle`, `cleanSaleTitle`) ou lit le titre d'une vente : `.title` ou `.saleTitle` sur
 * une valeur dont le nom dit une vente (`sale`, `displaySale`, `favorite.sale`, `listing`…).
 */
const ROOT = "src/components";
const SALE_VALUE = /(?:^|\.)(?:\w*sale|\w*Sale|listing)$/;

/**
 * Exceptions voulues : sorties hors des listes, de la carte, de /favoris et de la fiche, laissées à un
 * lot à part, et la garde de la carte, qui ne l'affiche pas. Un fichier corrigé sort de la liste (le
 * test le demande).
 */
const ALLOWED: Record<string, string> = {
  // Vente proposée à la fin de l'inscription : lue dans la vue publique, sans relecture.
  "src/components/InvestorOnboarding.tsx": "saleDisplayTitle(suggestedSale)",
  // « Mes ventes débloquées » : résumé envoyé par le serveur (`listUnlockedSales`), sans relecture.
  "src/components/UnlockedSalesPage.tsx": "sale.title",
  // Comparaisons : ventes d'un ensemble enregistré, servies par le serveur.
  "src/components/ComparisonsPage.tsx": "sale.title",
  // Explorateur DPE de la recherche : ventes calculées par le serveur (`/api/dpe-explorer`).
  "src/components/search/SearchStatisticsPanel.tsx": "cleanSaleTitle(item.title)",
  // Prochaines annonces du tribunal : autres ventes, servies par les statistiques du tribunal.
  "src/components/sale-detail/ListingStatistics.tsx": "listing.title",
  // Notifications d'alerte : titre calculé par le serveur à l'envoi de l'alerte.
  "src/components/AlertNotificationPanel.tsx": "cleanSaleTitle(notification.saleTitle)",
  // Garde de la carte : le titre n'est pas affiché (la bulle prend `saleHeading`), mais il est vidé
  // dès qu'un champ est retenu, car `surface.ts` en déduit la famille du bien (studio, surface estimée).
  "src/components/search/MapPanel.tsx": "title: anyReviewedFieldBlocked ? … : sale.title",
};

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "admin" ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.(?:test|spec)\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** Lectures du titre stocké d'une vente dans un fichier : « ligne : texte ». */
function storedTitleReads(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const reads: string[] = [];
  const report = (node: ts.Node) =>
    reads.push(
      `${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} : ${node.getText()}`,
    );
  const visit = (node: ts.Node) => {
    if (
      ts.isImportDeclaration(node) &&
      (node.moduleSpecifier as ts.StringLiteral).text === "@/lib/sale-title"
    ) {
      report(node);
    } else if (
      ts.isPropertyAccessExpression(node) &&
      ((node.name.text === "title" && SALE_VALUE.test(node.expression.getText())) ||
        node.name.text === "saleTitle")
    ) {
      report(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return reads;
}

describe("titre stocké d'une vente dans l'interface", () => {
  it("n'est lu que par les exceptions listées", () => {
    const readers = Object.fromEntries(
      sourceFiles(ROOT)
        .map((file) => [relative(".", file).split("\\").join("/"), storedTitleReads(file)] as const)
        .filter(([, reads]) => reads.length > 0),
    );
    expect(Object.keys(readers).sort(), JSON.stringify(readers, null, 2)).toEqual(
      Object.keys(ALLOWED).sort(),
    );
  });
});
