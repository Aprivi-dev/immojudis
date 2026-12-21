import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import ArrowUpRight from "lucide-react/dist/esm/icons/arrow-up-right.js";
import { ContactForm } from "@/components/ContactForm";
import { ContactPrefilledForm } from "@/components/ContactPrefilledForm";
import { Card, PageShell } from "@/components/ui/primitives";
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
      eyebrow="Contact"
      title="Une question sur une vente, un accès ou vos données ?"
      description={`Écrivez-nous : nous répondons par email, ${CONTACT_RESPONSE_DELAY}. Si votre question concerne une annonce, indiquez son adresse ou son identifiant pour accélérer la réponse.`}
      width="wide"
    >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
        <Card as="section" aria-labelledby="contact-form-title">
          <h2 id="contact-form-title" className="font-display text-2xl font-semibold">
            Envoyer un message
          </h2>
          <div className="mt-4">
            {/* `useSearchParams` demande une frontière Suspense ; le formulaire habituel sert de repli. */}
            <Suspense fallback={<ContactForm />}>
              <ContactPrefilledForm />
            </Suspense>
          </div>
        </Card>

        <div className="grid gap-4">
          <Card as="section" aria-labelledby="contact-direct">
            <h2 id="contact-direct" className="font-display text-xl font-semibold">
              Par email ou par téléphone
            </h2>
            {publisher.contactEmail ? (
              <p className="mt-2 text-sm">
                <a
                  className="font-semibold text-gold-text underline"
                  href={`mailto:${publisher.contactEmail}?subject=${encodeURIComponent("Question sur Immojudis")}`}
                >
                  {publisher.contactEmail}
                </a>
              </p>
            ) : (
              <p className="mt-2 text-sm text-ink-soft">
                Les coordonnées directes seront publiées ici avant l’ouverture des achats Analyse.
                Le formulaire reste le moyen le plus simple de nous écrire.
              </p>
            )}
            {publisher.contactPhone ? (
              <p className="mt-2 text-sm">
                Téléphone :{" "}
                <a
                  className="font-semibold text-gold-text underline"
                  href={`tel:${publisher.contactPhone.replace(/[^+\d]/g, "")}`}
                >
                  {publisher.contactPhone}
                </a>
              </p>
            ) : null}
          </Card>

          <Card as="section" aria-labelledby="contact-rights">
            <h2 id="contact-rights" className="font-display text-xl font-semibold">
              Exercer vos droits
            </h2>
            <p data-testid="contact-withdrawal" className="mt-2 text-sm text-ink-soft">
              Pour vous rétracter d’un abonnement ou d’un achat, utilisez «{" "}
              <Link
                href={WITHDRAWAL_PAGE_LINK.href}
                className="font-semibold text-gold-text underline"
              >
                {WITHDRAWAL_PAGE_LINK.label}
              </Link>{" "}
              », après connexion. Vous ne pouvez pas vous connecter, ou votre contrat n’apparaît pas
              ?{" "}
              {publisher.contactEmail ? (
                <>
                  Envoyez votre rétractation par email à{" "}
                  <a
                    className="font-semibold text-gold-text underline"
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
              <Link href="/mes-droits" className="font-semibold text-gold-text underline">
                Mes droits
              </Link>
              .
            </p>
            <Link
              href="/mes-droits"
              className="mt-3 inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-gold-text underline"
            >
              Ouvrir Mes droits <ArrowUpRight className="size-4" aria-hidden />
            </Link>
          </Card>

          <Card as="section" aria-labelledby="contact-pro">
            <h2 id="contact-pro" className="font-display text-xl font-semibold">
              Vous êtes professionnel ?
            </h2>
            <p className="mt-2 text-sm text-ink-soft">
              L’espace professionnel permet de préparer une annonce et ses pièces.
            </p>
            <Link
              href="/publish"
              className="mt-3 inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-gold-text underline"
            >
              Préparer une annonce <ArrowUpRight className="size-4" aria-hidden />
            </Link>
          </Card>
        </div>
      </div>
    </PageShell>
  );
}
