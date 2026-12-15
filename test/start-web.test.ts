import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const startWebUrl = pathToFileURL(resolve("scripts/start-web.mjs")).href;

type StartWebModule = {
  buildStartArgs: (
    env?: Record<string, string | undefined>,
    extraArgs?: string[],
  ) => string[];
};

async function loadStartWeb(): Promise<StartWebModule> {
  return (await import(startWebUrl)) as StartWebModule;
}

function runWrapperProcess(childArgs: string[]): Promise<{
  code: number | null;
  signal: NodeJS.Signals | null;
}> {
  const runnerScript = `
    import { startWeb } from ${JSON.stringify(startWebUrl)};
    startWeb({
      execPath: process.execPath,
      args: ${JSON.stringify(childArgs)},
      stdio: ["ignore", "pipe", "inherit"],
    }).stdout?.on("data", (chunk) => {
      process.stdout.write(chunk);
    });
  `;
  return new Promise((resolveExit, reject) => {
    const proc = spawn(
      process.execPath,
      ["--input-type=module", "-e", runnerScript],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    proc.on("error", reject);
    proc.on("exit", (code, signal) => {
      resolveExit({ code, signal });
    });
  });
}

test("buildStartArgs defaults to loopback 127.0.0.1:3000 and trims env overrides", async () => {
  const { buildStartArgs } = await loadStartWeb();

  const defaults = buildStartArgs({}, []);
  assert.match(defaults[0] ?? "", /next\/dist\/bin\/next$/);
  assert.deepEqual(defaults.slice(1), [
    "start",
    "-H",
    "127.0.0.1",
    "-p",
    "3000",
  ]);

  const whitespace = buildStartArgs({ HOST: "   ", PORT: "  " }, []);
  assert.deepEqual(whitespace.slice(1), [
    "start",
    "-H",
    "127.0.0.1",
    "-p",
    "3000",
  ]);

  const custom = buildStartArgs({ HOST: " 0.0.0.0 ", PORT: " 10000 " }, [
    "--keepAliveTimeout",
    "5000",
  ]);
  assert.deepEqual(custom.slice(1), [
    "start",
    "-H",
    "0.0.0.0",
    "-p",
    "10000",
    "--keepAliveTimeout",
    "5000",
  ]);
});

test("startWeb propagates non-zero child exit codes", async () => {
  const result = await runWrapperProcess(["-e", "process.exit(7)"]);
  assert.deepEqual(result, { code: 7, signal: null });
});

test("startWeb forwards SIGTERM and exits with the child's terminating signal", async () => {
  const runnerScript = `
    import { startWeb } from ${JSON.stringify(startWebUrl)};
    const child = startWeb({
      execPath: process.execPath,
      args: ["-e", "process.stdout.write('ready\\\\n'); setInterval(() => {}, 1000);"],
      stdio: ["ignore", "pipe", "inherit"],
    });
    child.stdout?.on("data", (chunk) => process.stdout.write(chunk));
  `;

  const result = await new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolveExit, reject) => {
    const proc = spawn(
      process.execPath,
      ["--input-type=module", "-e", runnerScript],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    let sent = false;
    proc.stdout.on("data", (chunk) => {
      if (!sent && chunk.toString().includes("ready")) {
        sent = true;
        proc.kill("SIGTERM");
      }
    });
    proc.on("error", reject);
    proc.on("exit", (code, signal) => {
      resolveExit({ code, signal });
    });
  });

  assert.deepEqual(result, { code: null, signal: "SIGTERM" });
});
