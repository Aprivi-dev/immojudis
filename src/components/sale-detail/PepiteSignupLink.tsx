import { VisitorSignupInvite } from "./VisitorSignupInvite";

/**
 * Action du bloc « Pourquoi cette pépite » verrouillé pour un visiteur sans compte (fiche et aperçu
 * public) : l'invitation commune au compte gratuit (`VisitorSignupInvite`), tenue d'un seul tenant
 * dans la ligne en flex du bloc, son lien souligné comme les autres liens du bloc.
 */
export function PepiteSignupLink({ href }: { href: string }) {
  return (
    <span className="[&_a]:text-gold-text [&_a]:underline [&_a]:underline-offset-4">
      <VisitorSignupInvite href={href} />
    </span>
  );
}
