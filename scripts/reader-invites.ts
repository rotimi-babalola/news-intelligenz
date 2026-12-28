import { database } from "../src/db.js";
import {
  issueReaderInvite,
  listReaderInvites,
  revokeReaderInvite,
} from "../src/reader/invites.js";

function usage() {
  console.error(
    "Usage: reader-invites issue <label> [--limit <n>] | list | revoke <id>",
  );
  process.exitCode = 1;
}

async function runWithDatabase(
  task: (prisma: ReturnType<typeof database>) => Promise<void>,
  fallbackMessage: string,
) {
  const prisma = database();
  try {
    await task(prisma);
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : fallbackMessage);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

const args = process.argv.slice(2);
const action = args[0];

if (action === "list" && args.length === 1) {
  await runWithDatabase(async (prisma) => {
    const invites = await listReaderInvites(prisma);
    if (invites.length === 0) {
      console.log("No reader invites found.");
      return;
    }
    for (const invite of invites) {
      const lastUsed = invite.lastUsedAt
        ? invite.lastUsedAt.toISOString()
        : "never";
      console.log(
        `${invite.id}  ${invite.status.padEnd(7)}  ${String(invite.questionsToday).padStart(3)}/${invite.effectiveDailyLimit}  lastUsed=${lastUsed}  ${invite.label}`,
      );
    }
  }, "Invite list failed");
} else if (action === "revoke" && args.length === 2 && args[1]) {
  const id = args[1];
  await runWithDatabase(async (prisma) => {
    if (!(await revokeReaderInvite(prisma, id))) {
      throw new Error("Active invite not found");
    }
    console.log("Reader invite revoked");
  }, "Invite revoke failed");
} else if (
  action === "issue" &&
  args[1] &&
  (args.length === 2 || (args.length === 4 && args[2] === "--limit" && args[3]))
) {
  const label = args[1];
  const rawLimit = args.length === 4 ? args[3] : undefined;
  if (rawLimit !== undefined && !/^\d+$/.test(rawLimit)) {
    console.error("Daily limit must be a positive integer");
    process.exitCode = 1;
  } else {
    const dailyLimit =
      rawLimit !== undefined ? Number.parseInt(rawLimit, 10) : undefined;
    await runWithDatabase(async (prisma) => {
      const invite = await issueReaderInvite(prisma, label, { dailyLimit });
      console.log(
        `ID: ${invite.id}\nLabel: ${invite.label}\nDaily limit: ${invite.effectiveDailyLimit}\nInvite code (shown once): ${invite.token}`,
      );
    }, "Invite issue failed");
  }
} else {
  usage();
}
