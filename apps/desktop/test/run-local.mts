// Nis programin pa Electron (për teste): serveri lokal + Next standalone.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { startServer } from "../src/server.ts";
import { LOCAL_ALIAS } from "../src/auth.ts";
const dataDir = process.argv[2] ?? "/tmp/claude-0/tufa-data";
const nextPort = 47900;
let ready = false;
const srv = await startServer({ dataDir, sqlDir: join(import.meta.dirname, "../build/sql"), port: 47821, nextPort: () => (ready ? nextPort : null), log: (m) => console.log("[srv]", m) });
const child = spawn(process.execPath, [join(import.meta.dirname, "../build/web/apps/web/server.js")], {
  env: { ...process.env, PORT: String(nextPort), HOSTNAME: "127.0.0.1", TUFA_LOCAL_EMAIL: LOCAL_ALIAS, TUFA_LOCAL_PASSWORD: srv.config.localPassword, NODE_ENV: "production" },
  stdio: ["ignore", "pipe", "inherit"],
});
child.stdout.on("data", (d) => { const s = String(d); process.stdout.write("[next] " + s); if (s.includes("Ready")) ready = true; });
process.on("SIGTERM", () => { child.kill(); process.exit(0); });
