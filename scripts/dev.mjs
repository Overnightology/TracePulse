import { spawn } from "node:child_process";

const services = [
  ["api", ["--prefix", "packages/server", "run", "dev"]],
  ["web", ["--prefix", "packages/web-ui", "run", "dev"]],
];

const children = services.map(([name, args]) => {
  const child = spawn("npm", args, { stdio: ["ignore", "pipe", "pipe"], env: process.env });
  const print = (chunk) =>
    chunk
      .toString()
      .split("\n")
      .filter(Boolean)
      .forEach((line) => console.log(`[${name}] ${line}`));
  child.stdout.on("data", print);
  child.stderr.on("data", print);
  child.on("exit", (code) => {
    console.log(`[${name}] exited with code ${code}`);
    shutdown();
  });
  return child;
});

function shutdown() {
  for (const child of children) if (child.exitCode === null) child.kill("SIGINT");
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
