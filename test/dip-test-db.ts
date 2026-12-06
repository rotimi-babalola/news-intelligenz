import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { after } from "node:test";
import path from "node:path";
import pg from "pg";

const root = process.cwd();
const schemas: { baseUrl: string; name: string }[] = [];

after(async () => {
  for (const { baseUrl, name } of schemas) {
    const admin = new pg.Pool({ connectionString: baseUrl });
    try {
      await admin.query(`DROP SCHEMA ${name} CASCADE`);
    } finally {
      await admin.end();
    }
  }
});

// Replaying the migration files over one connection avoids spawning Prisma's
// schema engine for every schema, which dominated the integration suite.
let migrations: Promise<string[]> | undefined;
function migrationScripts() {
  return (migrations ??= (async () => {
    const dir = path.join(root, "prisma/migrations");
    const names = (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    return Promise.all(
      names.map((name) =>
        readFile(path.join(dir, name, "migration.sql"), "utf8"),
      ),
    );
  })());
}

export async function provisionSchema(directUrl: string, schema: string) {
  const url = new URL(directUrl);
  url.searchParams.delete("schema");
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    await client.query(
      `SET search_path TO ${client.escapeIdentifier(schema)}, public`,
    );
    for (const sql of await migrationScripts()) await client.query(sql);
  } finally {
    await client.end();
  }
}

// Each caller gets a fresh schema with all migrations applied; callers never
// share state, and rerunning a suite leaves no residue behind.
export async function isolatedDatabase() {
  const configured = new URL(process.env.DATABASE_URL!);
  configured.searchParams.delete("schema");
  const baseUrl = configured.toString();
  const admin = new pg.Pool({ connectionString: baseUrl });
  const schema = `test_${randomUUID().replaceAll("-", "")}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.end();
  schemas.push({ baseUrl, name: schema });
  // Neon's pooler keeps a session search_path from whichever client used the
  // connection last, so tests connect to the direct host.
  const direct = new URL(process.env.DATABASE_URL_UNPOOLED || baseUrl);
  direct.searchParams.set("schema", schema);
  process.env.DATABASE_URL = direct.toString();
  await provisionSchema(direct.toString(), schema);
  const { database } = await import("../src/db.js");
  return database();
}
