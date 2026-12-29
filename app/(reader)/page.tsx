import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  checkReaderPageAccess,
  getPersonalDailyQuota,
} from "../../src/reader/access";
import { evaluatePageBotVerification } from "../../src/reader/bot-verification";
import { Landing } from "./_components/landing";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Klarantwort",
  description:
    "Ask about German parliamentary activity in German or English. Every answer cites the official DIP record.",
};

export default async function Home() {
  const requestHeaders = await headers();
  const access = await checkReaderPageAccess(requestHeaders, {
    detectActiveSession: true,
    retainClient: true,
  });
  const sharedPrisma = access.status === "allowed" ? access.prisma : undefined;
  try {
    if (access.status === "unauthorized") redirect("/access");
    if (access.status === "service_paused") {
      return <Landing paused />;
    }
    const verification = evaluatePageBotVerification(requestHeaders);
    const quota = await getPersonalDailyQuota(requestHeaders, {
      prisma: sharedPrisma,
    });
    return (
      <Landing
        showSignOut={access.status === "allowed" && access.inviteId !== null}
        initialQuota={quota}
        verification={verification}
      />
    );
  } finally {
    await sharedPrisma?.$disconnect();
  }
}
