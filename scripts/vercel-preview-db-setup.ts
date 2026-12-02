import { spawn } from "node:child_process";

import { PrismaClient } from "@prisma/client";

import { runPreviewDbSetup, type PreviewDbDeps } from "./lib/preview-db-setup";

function run(command: string, args: string[], env: Record<string, string | undefined>): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: env as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(output);
      else reject(Object.assign(new Error(`${command} ${args.join(" ")} exited with ${code}`), { output }));
    });
  });
}

const deps: PreviewDbDeps = {
  migrate: (unpooledUrl) =>
    run("npx", ["--no-install", "prisma", "migrate", "deploy"], { ...process.env, DATABASE_URL: unpooledUrl }),
  countUsers: async (unpooledUrl) => {
    const client = new PrismaClient({ datasourceUrl: unpooledUrl });
    try {
      const [row] = await client.$queryRaw<Array<{ count: number }>>`SELECT count(*)::int AS count FROM "User"`;
      return row?.count ?? 0;
    } finally {
      await client.$disconnect();
    }
  },
  seed: (extraEnv) => run("node", ["--import", "tsx", "prisma/seed.ts"], { ...process.env, ...extraEnv }),
  log: (line) => console.info(line)
};

runPreviewDbSetup(process.env, deps).catch(async (error) => {
  // Never print a raw error that could carry a URL: scrub it, and print captured child output scrubbed too.
  const { scrubOutput } = await import("./lib/preview-db-setup");
  const captured = typeof error?.output === "string" ? `\n${error.output}` : "";
  console.error(scrubOutput(`${error instanceof Error ? error.message : String(error)}${captured}`));
  process.exit(1);
});
