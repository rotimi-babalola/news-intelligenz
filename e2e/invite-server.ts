import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import pg from "pg";

const root = process.cwd();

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

async function applyMigrations(directUrl: string, schema: string) {
  const cleanUrl = new URL(directUrl);
  cleanUrl.searchParams.delete("schema");
  const client = new pg.Client({ connectionString: cleanUrl.toString() });
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${client.escapeIdentifier(schema)}`);
    await client.query(
      `SET search_path TO ${client.escapeIdentifier(schema)}, public`,
    );
    const dir = path.join(root, "prisma", "migrations");
    const names = (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    for (const name of names) {
      const sql = await readFile(path.join(dir, name, "migration.sql"), "utf8");
      await client.query(sql);
    }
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

async function waitForAccessReady(baseUrl: string, child: ChildProcess) {
  const deadline = Date.now() + 30_000;
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });
  while (Date.now() < deadline) {
    if (exited) {
      throw new Error(
        "Invite-mode Next.js server exited before becoming ready",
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
  throw new Error("Timed out waiting for invite-mode Next.js server");
}

export type InviteE2eServer = {
  baseUrl: string;
  issueInvite: (
    label: string,
    dailyLimit?: number,
  ) => Promise<{ id: string; token: string }>;
  revokeInvite: (id: string) => Promise<void>;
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
  await applyMigrations(cleanBaseUrl, schema);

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

  const pool = new pg.Pool({ connectionString: cleanBaseUrl });
  const qualified = `"${schema}"."reader_invites"`;

  try {
    await waitForAccessReady(baseUrl, child);
  } catch (cause) {
    child.kill("SIGTERM");
    await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await pool.end();
    throw cause;
  }

  return {
    baseUrl,
    async issueInvite(label: string, dailyLimit?: number) {
      const id = randomUUID();
      const token = randomBytes(32).toString("base64url");
      const verifier = createHash("sha256").update(token).digest("hex");
      await pool.query(
        `INSERT INTO ${qualified} ("id", "label", "verifier", "daily_limit") VALUES ($1, $2, $3, $4)`,
        [id, label, verifier, dailyLimit ?? null],
      );
      return { id, token };
    },
    async revokeInvite(id: string) {
      await pool.query(
        `UPDATE ${qualified} SET "revoked_at" = NOW() WHERE "id" = $1`,
        [id],
      );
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
      await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await pool.end();
    },
  };
}
