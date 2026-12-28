import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { checkReaderPageAccess } from "../../src/reader/access";
import { Landing } from "./_components/landing";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Klarantwort",
  description:
    "Ask about German parliamentary activity in German or English. Every answer cites the official DIP record.",
};

export default async function Home() {
  const access = await checkReaderPageAccess(await headers(), {
    detectActiveSession: true,
  });
  if (access.status === "unauthorized") redirect("/access");
  if (access.status === "service_paused") {
    return <Landing paused />;
  }
  return (
    <Landing
      showSignOut={access.status === "allowed" && access.inviteId !== null}
    />
  );
}
