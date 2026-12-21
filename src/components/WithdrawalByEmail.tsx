import Link from "next/link";

/**
 * Recours par email d'une rétractation, commun à la page « Renoncer au contrat » et à la page de
 * connexion. Sans adresse de contact publiée (`NEXT_PUBLIC_LEGAL_CONTACT_EMAIL`), aucune adresse n'est
 * inventée : le recours renvoie à la page Contact.
 */

/** Lien dans le texte des pages de rétractation : le recours par email et les liens qui l'entourent. */
export const withdrawalLinkClass = "font-semibold text-gold-text underline underline-offset-4";

function ContactPageLink() {
  return (
    <Link href="/contact" className={withdrawalLinkClass}>
      page Contact
    </Link>
  );
}

function EmailLink({ email }: { email: string }) {
  return (
    <a href={`mailto:${email}`} className={withdrawalLinkClass}>
      {email}
    </a>
  );
}

/** « par email à {adresse} » ; sans adresse publiée, « depuis la page Contact ». */
export function ByEmail({ email }: { email: string | null }) {
  return email ? (
    <>
      par email à <EmailLink email={email} />
    </>
  ) : (
    <>
      depuis la <ContactPageLink />
    </>
  );
}

/** « par email à {adresse}, ou depuis la page Contact » ; sans adresse publiée, « depuis la page Contact ». */
export function ByEmailOrContactPage({ email }: { email: string | null }) {
  return email ? (
    <>
      par email à <EmailLink email={email} />, ou depuis la <ContactPageLink />
    </>
  ) : (
    <>
      depuis la <ContactPageLink />
    </>
  );
}
