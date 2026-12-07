// Probes scoped pinned retrieval against unscoped global retrieval on bilingual
// follow-up questions so switch-prompt thresholds come from measured score
// margins rather than guesses.
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { database } from "../src/db.js";
import { PROCEEDING_SELECTION_LIMIT } from "../src/dip/constants.js";
import { embeddingConfig } from "../src/dip/search/embedding.js";
import { searchFollowUpDossiers } from "../src/dip/search/dossiers.js";

const schema = z.object({
  cases: z
    .array(
      z.object({
        kind: z.enum(["anaphoric", "detail", "unanswerable", "topic_shift"]),
        language: z.enum(["en", "de"]),
        pinned: z.array(z.string().min(1)).min(1),
        question: z.string().trim().min(1),
        expectSwitch: z.boolean(),
        expectedCandidate: z.string().min(1).optional(),
      }),
    )
    .min(1),
});

const path = process.argv[2] === "--" ? process.argv[3] : process.argv[2];
if (!path)
  throw new Error(
    "Usage: node --env-file=.env dist/scripts/evaluate-follow-up.js <fixture.json>",
  );

const { cases } = schema.parse(JSON.parse(await readFile(path, "utf8")));

const prisma = database();
try {
  const results = [];
  for (const entry of cases) {
    const { pinned, global } = await searchFollowUpDossiers(
      prisma,
      entry.question,
      {
        pinnedApiIds: entry.pinned,
        globalLimit: PROCEEDING_SELECTION_LIMIT,
      },
    );
    const pinnedSet = new Set(entry.pinned);
    const pinnedTop = pinned[0] ?? null;
    const pinnedScore = pinnedTop?.ranking.strongestEvidence ?? 0;
    const inGlobalTop = global.some((d) => pinnedSet.has(d.apiId));

    const otherCandidates = global
      .filter((d) => !d.parentMissing && !pinnedSet.has(d.apiId))
      .sort(
        (a, b) =>
          b.ranking.strongestEvidence - a.ranking.strongestEvidence ||
          a.apiId.localeCompare(b.apiId, "en", { numeric: true }),
      );
    const topOther = otherCandidates[0] ?? null;
    const topOtherScore = topOther?.ranking.strongestEvidence ?? 0;
    const margin = topOtherScore - pinnedScore;

    results.push({
      kind: entry.kind,
      language: entry.language,
      pinned: entry.pinned,
      question: entry.question,
      expectSwitch: entry.expectSwitch,
      expectedCandidate: entry.expectedCandidate ?? null,
      inGlobalTop,
      pinnedScore: Number(pinnedScore.toFixed(4)),
      pinnedPageEvidence: pinnedTop?.hasPageEvidence ?? false,
      topOther: topOther
        ? {
            apiId: topOther.apiId,
            title: topOther.title,
            type: topOther.type,
            strongestEvidence: Number(topOtherScore.toFixed(4)),
          }
        : null,
      margin: Number(margin.toFixed(4)),
    });
    console.error(
      `  ${results.length}/${cases.length} [${entry.kind}/${entry.language}] pinned=${pinnedScore.toFixed(4)} (inGlobal=${inGlobalTop}) other=${topOther?.apiId ?? "-"}:${topOtherScore.toFixed(4)} margin=${margin.toFixed(4)}`,
    );
  }

  console.log(
    JSON.stringify(
      {
        index: embeddingConfig().indexId,
        corpus: "public",
        globalLimit: PROCEEDING_SELECTION_LIMIT,
        cases: results,
      },
      null,
      2,
    ),
  );
} finally {
  await prisma.$disconnect();
}
