import { spawn } from "node:child_process";

const children = [
  spawn("npm", ["run", "dev", "-w", "@cds/id-verify-api"], { stdio: "inherit", shell: false }),
  spawn("npm", ["run", "dev", "-w", "@cds/id-verify-web"], { stdio: "inherit", shell: false }),
];

function stop() {
  for (const child of children) child.kill("SIGTERM");
}

process.on("SIGINT", stop);
process.on("SIGTERM", stop);

for (const child of children) {
  child.on("exit", (code) => {
    if (code && code !== 0) {
      stop();
      process.exit(code);
    }
  });
}
