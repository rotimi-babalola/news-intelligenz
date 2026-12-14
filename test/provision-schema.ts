import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";

const root = process.cwd();

// Replaying the migration files over one connection avoids spawning Prisma's
// schema engine for every isolated schema.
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

export async function provisionSchema(
  directUrl: string,
  schema: string,
  { createSchema = false }: { createSchema?: boolean } = {},
) {
  const url = new URL(directUrl);
  url.searchParams.delete("schema");
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    const escaped = client.escapeIdentifier(schema);
    if (createSchema) {
      await client.query(`CREATE SCHEMA ${escaped}`);
    }
    await client.query(`SET search_path TO ${escaped}, public`);
    for (const sql of await migrationScripts()) await client.query(sql);
  } finally {
    await client.end();
  }
}
