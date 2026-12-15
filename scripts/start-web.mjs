import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const FORWARDED_SIGNALS = ["SIGINT", "SIGTERM"];

export function buildStartArgs(
  env = process.env,
  extraArgs = process.argv.slice(2),
) {
  const nextBin = require.resolve("next/dist/bin/next");
  const host = env.HOST?.trim() || "127.0.0.1";
  const port = env.PORT?.trim() || "3000";
  return [nextBin, "start", "-H", host, "-p", port, ...extraArgs];
}

export function startWeb({
  execPath = process.execPath,
  args = buildStartArgs(),
  stdio = "inherit",
} = {}) {
  const child = spawn(execPath, args, { stdio });

  const forwardSignal = (signal) => {
    child.kill(signal);
  };

  for (const signal of FORWARDED_SIGNALS) {
    process.on(signal, forwardSignal);
  }

  const cleanupSignalListeners = () => {
    for (const signal of FORWARDED_SIGNALS) {
      process.off(signal, forwardSignal);
    }
  };

  child.on("error", (error) => {
    cleanupSignalListeners();
    console.error("Failed to start Next.js server:", error);
    process.exit(1);
  });

  child.on("exit", (code, signal) => {
    cleanupSignalListeners();
    if (signal) {
      process.kill(process.pid, signal);
    } else {
      process.exit(code ?? 0);
    }
  });

  return child;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  startWeb();
}
