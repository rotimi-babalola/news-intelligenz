// Dumps the per-question dossier score matrix that the multi-proceeding
// selection rule is calibrated against. No model calls beyond query embedding,
// so a run is cheap and repeatable against the same corpus snapshot.
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { database } from "../src/db.js";
import { hasCitablePageEvidence } from "../src/dip/search/dossier-builders.js";
import { embeddingConfig } from "../src/dip/search/embedding.js";
import { searchProceedingDossiers } from "../src/dip/search/dossiers.js";

const TOP = 20;

const labels = z.object({
  reviewed: z.literal(true),
  cases: z
    .array(
      z.object({
        question: z.string().trim().min(1),
        language: z.enum(["en", "de"]),
        proceeding: z.string().min(1).optional(),
        expectAbstain: z.boolean().default(false),
      }),
    )
    .min(1),
});

const path = process.argv[2] === "--" ? process.argv[3] : process.argv[2];
if (!path) throw new Error("Usage: pnpm evaluate:selection -- labels.json");
const { cases } = labels.parse(JSON.parse(await readFile(path, "utf8")));

const prisma = database();
try {
  const details = [];
  for (const entry of cases) {
    const dossiers = await searchProceedingDossiers(
      prisma,
      entry.question,
      TOP,
    );
    const rows = dossiers.map((dossier, index) => {
      const next = dossiers[index + 1];
      return {
        rank: index + 1,
        apiId: dossier.apiId,
        proceedingVersionNo: dossier.proceedingVersionNo,
        title: dossier.title,
        type: dossier.type,
        parentMissing: dossier.parentMissing,
        strongestEvidence: Number(dossier.ranking.strongestEvidence.toFixed(4)),
        gapToNext: Number(
          (
            dossier.ranking.strongestEvidence -
            (next?.ranking.strongestEvidence ??
              dossier.ranking.strongestEvidence)
          ).toFixed(4),
        ),
        stepCount: dossier.ranking.stepCount,
        recency: Number(dossier.ranking.recency.toFixed(4)),
        currentActivity: dossier.ranking.currentActivity,
        pageEvidence: hasCitablePageEvidence(dossier.evidence),
      };
    });
    details.push({
      question: entry.question,
      language: entry.language,
      expectedProceeding: entry.proceeding ?? null,
      expectAbstain: entry.expectAbstain,
      expectedRank:
        rows.find((row) => row.apiId === entry.proceeding)?.rank ?? null,
      dossiers: rows,
    });
    console.error(`  ${details.length}/${cases.length}`);
  }
  console.log(
    JSON.stringify(
      {
        index: embeddingConfig().indexId,
        corpus: "public",
        top: TOP,
        cases: details,
      },
      null,
      2,
    ),
  );
} finally {
  await prisma.$disconnect();
}
