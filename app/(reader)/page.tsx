import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  checkReaderPageAccess,
  hasActiveReaderSession,
} from "../../src/reader/access";
import { readAccessMode } from "../../src/reader/access-policy";
import { Landing } from "./_components/landing";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Klarantwort",
  description:
    "Ask about German parliamentary activity in German or English. Every answer cites the official DIP record.",
};

export default async function Home() {
  const requestHeaders = await headers();
  const access = await checkReaderPageAccess(requestHeaders);
  if (access.status === "unauthorized") redirect("/access");
  if (access.status === "service_paused") {
    return <Landing paused />;
  }
  const showSignOut =
    access.status === "allowed" &&
    (access.inviteId !== null ||
      (readAccessMode() === "public" &&
        (await hasActiveReaderSession(requestHeaders))));
  return <Landing showSignOut={showSignOut} />;
}
