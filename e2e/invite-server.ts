import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { saveDipEmbedding } from "../src/dip/db/search";
import { EMBEDDING_DIMENSIONS } from "../src/dip/constants";
import { embeddingConfig } from "../src/dip/search/embedding";
import { issueReaderInvite, revokeReaderInvite } from "../src/reader/invites";
import { provisionSchema } from "../test/provision-schema";

const root = process.cwd();
const MAX_LOG_CHARS = 8_192;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not allocate local port")));
        return;
      }
      server.close(() => resolve(address.port));
    });
  });
}

function captureOutputTail(child: ChildProcess) {
  let tail = "";
  const append = (chunk: Buffer | string) => {
    tail += chunk.toString();
    if (tail.length > MAX_LOG_CHARS) {
      tail = tail.slice(tail.length - MAX_LOG_CHARS);
    }
  };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  return () => tail.trim();
}

async function seedPublicSourceFixtures(directUrl: string, schema: string) {
  const client = new pg.Client({ connectionString: directUrl });
  await client.connect();
  try {
    await client.query(
      `SET search_path TO ${client.escapeIdentifier(schema)}, public`,
    );
    // Seed one minimal proceeding, step, and document reference so E2E tests
    // can prove /source/* routes render HTTP 200 publicly without an invite.
    await client.query(
      `INSERT INTO "proceedings" ("api_id", "title", "proceeding_type", "electoral_term", "source_updated_at", "metadata", "latest_version_no")
       VALUES ('339848', 'Stromnetzentgelte', 'Kleine Anfrage', 21, NOW(), '{}'::jsonb, 1)`,
    );
    await client.query(
      `INSERT INTO "proceeding_steps" ("api_id", "proceeding_id", "institution", "step_label", "title", "document_type", "source_updated_at", "metadata", "latest_version_no")
       VALUES ('701888', '339848', 'Bundestag', 'Antwort', 'Antwort der Bundesregierung', 'Drucksache', NOW(), '{}'::jsonb, 1)`,
    );
    await client.query(
      `INSERT INTO "document_references" ("step_id", "proceeding_id", "reference_id", "document_number", "pdf_url", "metadata")
       VALUES ('701888', '339848', '291709', '21/100', 'https://dserver.bundestag.de/btd/21/001/2100100.pdf', '{}'::jsonb)`,
    );
  } finally {
    await client.end();
  }
}

async function waitForAccessReady(
  baseUrl: string,
  child: ChildProcess,
  readLogs: () => string,
) {
  const deadline = Date.now() + 30_000;
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });
  while (Date.now() < deadline) {
    if (exited) {
      const logs = readLogs();
      throw new Error(
        `Invite-mode Next.js server exited before becoming ready${logs ? `:\n${logs}` : ""}`,
      );
    }
    try {
      const response = await fetch(`${baseUrl}/access`, { redirect: "manual" });
      if (response.status === 200) return;
    } catch {
      // Server still booting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const logs = readLogs();
  throw new Error(
    `Timed out waiting for invite-mode Next.js server${logs ? `:\n${logs}` : ""}`,
  );
}

export type InviteE2eServer = {
  baseUrl: string;
  issueInvite: (
    label: string,
    dailyLimit?: number,
  ) => Promise<{ id: string; token: string }>;
  revokeInvite: (id: string) => Promise<void>;
  getGlobalUsageCount: () => Promise<number>;
  seedMatchingEmbedding: (
    embeddingEnv: Record<string, string>,
  ) => Promise<void>;
  stop: () => Promise<void>;
};

export async function startInviteServer(
  envOverrides: Record<string, string> = {},
): Promise<InviteE2eServer> {
  const rawBase = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!rawBase) {
    throw new Error(
      "DATABASE_URL or DATABASE_URL_UNPOOLED is required for invite E2E tests",
    );
  }
  const base = new URL(rawBase);
  base.searchParams.delete("schema");
  const cleanBaseUrl = base.toString();

  const schema = `e2e_${randomUUID().replaceAll("-", "")}`;
  await provisionSchema(cleanBaseUrl, schema, { createSchema: true });
  await seedPublicSourceFixtures(cleanBaseUrl, schema);

  const schemaUrl = new URL(cleanBaseUrl);
  schemaUrl.searchParams.set("schema", schema);

  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(
    "pnpm",
    ["exec", "next", "start", "-H", "127.0.0.1", "-p", String(port)],
    {
      cwd: root,
      env: {
        ...process.env,
        DATABASE_URL: schemaUrl.toString(),
        READER_ACCESS_MODE: "invite",
        OPENAI_API_KEY: "",
        EMBEDDING_API_KEY: "",
        EMBEDDING_API_FORMAT: "",
        EMBEDDING_BASE_URL: "",
        EXPLAIN_API_KEY: "",
        EXPLAIN_BASE_URL: "",
        BUNDESTAG_API_KEY: "",
        ...envOverrides,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const readLogs = captureOutputTail(child);

  const pool = new pg.Pool({ connectionString: cleanBaseUrl });
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: cleanBaseUrl }, { schema }),
  });

  try {
    await waitForAccessReady(baseUrl, child, readLogs);
  } catch (cause) {
    child.kill("SIGTERM");
    await prisma.$disconnect();
    await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await pool.end();
    throw cause;
  }

  return {
    baseUrl,
    async issueInvite(label: string, dailyLimit?: number) {
      const invite = await issueReaderInvite(prisma, label, { dailyLimit });
      return { id: invite.id, token: invite.token };
    },
    async revokeInvite(id: string) {
      await revokeReaderInvite(prisma, id);
    },
    async getGlobalUsageCount() {
      const aggregate = await prisma.readerUsageDay.aggregate({
        _sum: { questionsCount: true },
      });
      return aggregate._sum.questionsCount ?? 0;
    },
    async seedMatchingEmbedding(embeddingEnv: Record<string, string>) {
      const savedEnv = {
        DATABASE_URL: process.env.DATABASE_URL,
        EMBEDDING_API_FORMAT: process.env.EMBEDDING_API_FORMAT,
        EMBEDDING_MODEL: process.env.EMBEDDING_MODEL,
        EMBEDDING_BASE_URL: process.env.EMBEDDING_BASE_URL,
        EMBEDDING_INDEX_ID: process.env.EMBEDDING_INDEX_ID,
        EMBEDDING_DOCUMENT_INSTRUCTION:
          process.env.EMBEDDING_DOCUMENT_INSTRUCTION,
        EMBEDDING_QUERY_INSTRUCTION: process.env.EMBEDDING_QUERY_INSTRUCTION,
      };
      try {
        process.env.DATABASE_URL = schemaUrl.toString();
        for (const [key, value] of Object.entries(embeddingEnv)) {
          process.env[key] = value;
        }
        const config = embeddingConfig();
        const vector = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) =>
          i === 0 ? 1 : 0,
        );
        await saveDipEmbedding(prisma, {
          sourceEntity: "vorgang",
          apiId: "339848",
          versionNo: 1,
          model: config.indexId,
          documentInstruction: config.documentInstruction,
          queryInstruction: config.queryInstruction,
          embedding: vector,
        });
      } finally {
        for (const [key, value] of Object.entries(savedEnv)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    },
    async stop() {
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 3_000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
      await prisma.$disconnect();
      await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await pool.end();
    },
  };
}
