import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ContactForm } from "@/components/ContactForm";
import { ContactPrefilledForm } from "@/components/ContactPrefilledForm";
import { PageShell } from "@/components/PageShell";
import { CONTACT_RESPONSE_DELAY } from "@/lib/contact-message";
import { publicLegalPublisher } from "@/lib/legal-documents";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { pageMetadata } from "@/lib/page-metadata";
import { WITHDRAWAL_PAGE_LINK } from "@/lib/navigation";

export const metadata: Metadata = pageMetadata({
  path: "/contact",
  title: "Contact",
  description:
    "Contacter l’équipe Immojudis : question sur une vente, un accès à votre compte ou vos données personnelles.",
});

export default function Page() {
  return (
    <>
      <BreadcrumbJsonLd trail={[{ name: "Contact", path: "/contact" }]} />
      <PageContent />
    </>
  );
}

function PageContent() {
  const publisher = publicLegalPublisher();
  return (
    <PageShell
      title="Une question sur une vente, un accès ou vos données ?"
      description={`Écrivez-nous : nous répondons par email, ${CONTACT_RESPONSE_DELAY}. Si votre question concerne une annonce, indiquez son adresse ou son identifiant pour accélérer la réponse.`}
    >
      <div className="grid gap-x-24 gap-y-16 border-t border-rule pt-10 lg:grid-cols-[minmax(0,1fr)_26rem] lg:pt-16">
        <section aria-labelledby="contact-form-title">
          <h2 id="contact-form-title" className="title-section">
            Envoyer un message
          </h2>
          <div className="mt-8">
            {/* `useSearchParams` demande une frontière Suspense ; le formulaire habituel sert de repli. */}
            <Suspense fallback={<ContactForm />}>
              <ContactPrefilledForm />
            </Suspense>
          </div>
        </section>

        <div className="*:border-t *:border-rule *:py-8 *:first:border-0 *:first:pt-0">
          <section aria-labelledby="contact-direct">
            <h2 id="contact-direct" className="title-row">
              Par email ou par téléphone
            </h2>
            {publisher.contactEmail ? (
              <p className="mt-3">
                <a
                  className="font-semibold underline underline-offset-4"
                  href={`mailto:${publisher.contactEmail}?subject=${encodeURIComponent("Question sur Immojudis")}`}
                >
                  {publisher.contactEmail}
                </a>
              </p>
            ) : (
              <p className="mt-3 leading-relaxed">
                Les coordonnées directes seront publiées ici avant l’ouverture des achats Analyse.
                Le formulaire reste le moyen le plus simple de nous écrire.
              </p>
            )}
            {publisher.contactPhone ? (
              <p className="mt-3">
                Téléphone :{" "}
                <a
                  className="font-semibold underline underline-offset-4"
                  href={`tel:${publisher.contactPhone.replace(/[^+\d]/g, "")}`}
                >
                  {publisher.contactPhone}
                </a>
              </p>
            ) : null}
          </section>

          <section aria-labelledby="contact-rights">
            <h2 id="contact-rights" className="title-row">
              Exercer vos droits
            </h2>
            <p data-testid="contact-withdrawal" className="mt-3 leading-relaxed">
              Pour vous rétracter d’un abonnement ou d’un achat, utilisez «{" "}
              <Link
                href={WITHDRAWAL_PAGE_LINK.href}
                className="font-semibold underline underline-offset-4"
              >
                {WITHDRAWAL_PAGE_LINK.label}
              </Link>{" "}
              », après connexion. Vous ne pouvez pas vous connecter, ou votre contrat n’apparaît pas
              ?{" "}
              {publisher.contactEmail ? (
                <>
                  Envoyez votre rétractation par email à{" "}
                  <a
                    className="font-semibold underline underline-offset-4"
                    href={`mailto:${publisher.contactEmail}`}
                  >
                    {publisher.contactEmail}
                  </a>
                  ,
                </>
              ) : (
                "Envoyez votre rétractation par le formulaire de cette page,"
              )}{" "}
              en indiquant vos prénom et nom, l’adresse de votre compte et le contrat concerné, avec
              sa date. Pour une demande sur vos données personnelles, utilisez{" "}
              <Link href="/mes-droits" className="font-semibold underline underline-offset-4">
                Mes droits
              </Link>
              .
            </p>
            <Link href="/mes-droits" className="text-action mt-2">
              Ouvrir Mes droits
            </Link>
          </section>

          <section aria-labelledby="contact-pro">
            <h2 id="contact-pro" className="title-row">
              Vous êtes professionnel ?
            </h2>
            <p className="mt-3 leading-relaxed">
              L’espace professionnel permet de préparer une annonce et ses pièces.
            </p>
            <Link href="/publish" className="text-action mt-2">
              Préparer une annonce
            </Link>
          </section>
        </div>
      </div>
    </PageShell>
  );
}
