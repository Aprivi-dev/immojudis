import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthGate } from "@/components/AuthGate";
import { RightsPage } from "./rights-page";

export const metadata: Metadata = {
  title: "Mes droits",
  description: "Exercer un droit sur ses données personnelles et suivre ses demandes.",
  robots: { index: false, follow: false },
};

export default function Page() {
  return (
    <AuthGate>
      <Suspense fallback={null}>
        <RightsPage />
      </Suspense>
    </AuthGate>
  );
}
