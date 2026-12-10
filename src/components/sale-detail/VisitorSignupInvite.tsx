import Link from "next/link";
import { FIRST_OPENED_SALE_TEXT } from "@/lib/sale-unlock-visitor-texts";

/**
 * L'invitation d'un visiteur à créer un compte, là où la fiche lui cache un montant (repère marché,
 * case « Le prix », plafond). Jamais de geste à faire après l'inscription : le déblocage s'applique
 * de lui-même (`sale-auto-unlock.ts`). Et jamais « cette fiche » : rien ne garantit que la vente
 * d'où l'on s'inscrit soit la première ouverte ensuite, ni qu'elle soit débloquable.
 */
export function VisitorSignupInvite({ href }: { href: string }) {
  return (
    <>
      <Link href={href}>Créez un compte gratuit</Link> : il débloque {FIRST_OPENED_SALE_TEXT}
    </>
  );
}
