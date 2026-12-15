/**
 * « Consignation » ne nomme que la consignation du prix, versée après la vente, et la Caisse des
 * dépôts et consignations : la somme remise avant d'enchérir est une garantie. Les passages de
 * `text` qui emploient le mot autrement ; `[]` quand il n'y en a aucun.
 */
export function misnamedConsignations(text: string): string[] {
  return (
    text
      .replace(/dépôts et consignations|consignation du prix/gi, "")
      .match(/.{0,40}consignation.{0,40}/gi) ?? []
  );
}
