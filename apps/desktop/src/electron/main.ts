/**
 * TUFA Business — programi desktop.
 * Nis bazën lokale (PGlite) dhe serverin lokal në 127.0.0.1:47821, pastaj aplikacionin Next.js si proces i veçantë,
 * dhe e hap në një dritare. Të dhënat ruhen në dosjen e programit të përdoruesit (userData/data).
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, shell, utilityProcess, type UtilityProcess } from "electron";
import { createServer } from "node:net";
import { connect } from "node:net";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { unzipSync } from "fflate";
import { dirname, join } from "node:path";
import { startServer } from "../server";
import { LOCAL_ALIAS } from "../auth";
import { FilingBridge, isPortalUrl } from "./filing";

const PORT = 47821;
const APP_URL = `http://127.0.0.1:${PORT}`;

if (!app.requestSingleInstanceLock()) app.quit();

const resources = app.isPackaged ? process.resourcesPath : join(__dirname, "..", "..", "build");
const webDir = join(resources, "web");
const sqlDir = join(resources, "sql");
const dataDir = join(app.getPath("userData"), "data");
const icon = join(resources, "icon.png");

let main: BrowserWindow | null = null;
let next: UtilityProcess | null = null;
let nextPort: number | null = null;
let nextReady = false;
let server: Awaited<ReturnType<typeof startServer>> | null = null;
const filing = new FilingBridge(join(__dirname, "preload-portal.js"), existsSync(icon) ? icon : undefined);

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

function waitForPort(port: number, timeout = 60000): Promise<void> {
  const until = Date.now() + timeout;
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const sock = connect(port, "127.0.0.1");
      sock.once("connect", () => {
        sock.destroy();
        resolve();
      });
      sock.once("error", () => {
        sock.destroy();
        if (Date.now() > until) reject(new Error("Aplikacioni nuk u nis në kohë."));
        else setTimeout(tryOnce, 150);
      });
    };
    tryOnce();
  });
}

/**
 * Aplikacioni Next ekzekutohet nga një kopje në dosjen e programit (një herë për çdo version):
 * paketa e instaluar mund të jetë vetëm për lexim (p.sh. kur macOS e hap nga një vend i përkohshëm).
 */
function preparedWebDir(): string {
  const target = join(app.getPath("userData"), "web", app.getVersion());
  const marker = join(target, ".gati");
  if (!existsSync(marker)) {
    log(`po kopjoj aplikacionin te ${target}`);
    rmSync(target, { recursive: true, force: true });
    cpSync(webDir, target, { recursive: true });
    const zip = join(target, "node_modules.zip");
    if (existsSync(zip)) {
      const files = unzipSync(readFileSync(zip));
      for (const [name, data] of Object.entries(files)) {
        if (name.endsWith("/")) continue;
        const file = join(target, "node_modules", ...name.split("/"));
        if (!file.startsWith(join(target, "node_modules"))) continue;
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, data);
      }
      rmSync(zip, { force: true });
    }
    writeFileSync(marker, new Date().toISOString());
    // versionet e vjetra
    for (const old of readdirSync(dirname(target))) if (old !== app.getVersion()) rmSync(join(dirname(target), old), { recursive: true, force: true });
  }
  return target;
}

async function startNext(localPassword: string) {
  nextPort = await freePort();
  const dir = preparedWebDir();
  next = utilityProcess.fork(join(dir, "apps", "web", "server.js"), [], {
    cwd: join(dir, "apps", "web"),
    serviceName: "TUFA web",
    stdio: "pipe",
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT: String(nextPort),
      HOSTNAME: "127.0.0.1",
      NEXT_TELEMETRY_DISABLED: "1",
      TUFA_LOCAL_EMAIL: LOCAL_ALIAS,
      TUFA_LOCAL_PASSWORD: localPassword,
    },
  });
  next.stdout?.on("data", (d) => log(`[web] ${d}`));
  next.stderr?.on("data", (d) => log(`[web] ${d}`));
  const exited = new Promise<never>((_, reject) => {
    next!.on("exit", (code) => {
      nextReady = false;
      if (!quitting) log(`[web] doli me kod ${code}`);
      reject(new Error(`Pjesa e faqeve u mbyll (kodi ${code}).`));
    });
  });
  exited.catch(() => {});
  await Promise.race([waitForPort(nextPort, 180000), exited]);
  nextReady = true;
}

const logs: string[] = [];
const logFile = join(app.getPath("userData"), "tufa.log");
try {
  mkdirSync(dirname(logFile), { recursive: true });
  writeFileSync(logFile, "");
} catch {
  /* pa regjistër në disk */
}
function log(m: string) {
  const line = `${new Date().toISOString()} ${String(m).trimEnd()}`;
  logs.push(line);
  if (logs.length > 2000) logs.shift();
  try {
    appendFileSync(logFile, line + "\n");
  } catch {
    /* disk */
  }
  if (!app.isPackaged) console.log(m);
}
log(`TUFA Business ${app.getVersion()} · ${process.platform} ${process.arch} · Electron ${process.versions.electron} · ${resources}`);

function loadingPage(text: string) {
  return `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html><body style="margin:0;display:grid;place-items:center;height:100vh;font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f5f7;color:#1b1d23"><div style="text-align:center"><div style="font-size:22px;font-weight:700">TUFA Business</div><div style="margin-top:8px;color:#6b7080">${text}</div></div></body></html>`)}`;
}

function createWindow() {
  main = new BrowserWindow({
    width: 1400,
    height: 920,
    minWidth: 380,
    title: "TUFA Business",
    icon: existsSync(icon) ? icon : undefined,
    backgroundColor: "#f4f5f7",
    webPreferences: { preload: join(__dirname, "preload-app.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  // Lidhjet jashtë programit hapen në shfletuesin e kompjuterit; portali e-Filing në dritaren e vet.
  main.webContents.setWindowOpenHandler(({ url }) => {
    if (isPortalUrl(url)) filing.openPortal(url);
    else if (url.startsWith(APP_URL)) void main?.loadURL(url);
    else if (/^(https?|mailto):/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  main.webContents.on("will-navigate", (event, url) => {
    if (url.startsWith(APP_URL) || url.startsWith("data:")) return;
    event.preventDefault();
    if (isPortalUrl(url)) filing.openPortal(url);
    else if (/^(https?|mailto):/.test(url)) void shell.openExternal(url);
  });
  main.on("closed", () => (main = null));
  void main.loadURL(loadingPage("Po hapet…"));
}

let quitting = false;

function buildMenu() {
  const backup = async () => {
    if (!server) return;
    const { filePath } = await dialog.showSaveDialog(main!, {
      title: "Ruaj kopje rezervë",
      defaultPath: `TUFA-kopje-${new Date().toISOString().slice(0, 10)}.tufa.tar.gz`,
      filters: [{ name: "Kopje TUFA", extensions: ["gz"] }],
    });
    if (!filePath) return;
    const dump = await server.db.dumpDataDir("gzip");
    writeFileSync(filePath, Buffer.from(await dump.arrayBuffer()));
    void dialog.showMessageBox(main!, { message: "Kopja rezervë u ruajt.", detail: `${filePath}\n\nDokumentet e ngarkuara janë në dosjen e të dhënave (storage).` });
  };
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(process.platform === "darwin" ? [{ role: "appMenu" as const }] : []),
    {
      label: "Skedari",
      submenu: [
        { label: "Ruaj kopje rezervë…", click: () => void backup() },
        { label: "Hap dosjen e të dhënave", click: () => void shell.openPath(dataDir) },
        { type: "separator" },
        { label: "Hap portalin e-Filing", click: () => filing.openPortal() },
        { type: "separator" },
        process.platform === "darwin" ? { role: "close", label: "Mbyll dritaren" } : { role: "quit", label: "Dil" },
      ],
    },
    { label: "Ndrysho", submenu: [{ role: "undo", label: "Zhbëj" }, { role: "redo", label: "Ribëj" }, { type: "separator" }, { role: "cut", label: "Prit" }, { role: "copy", label: "Kopjo" }, { role: "paste", label: "Ngjit" }, { role: "selectAll", label: "Zgjidh të gjitha" }] },
    {
      label: "Pamja",
      submenu: [
        { role: "reload", label: "Rifresko" },
        { role: "resetZoom", label: "Madhësia normale" },
        { role: "zoomIn", label: "Zmadho" },
        { role: "zoomOut", label: "Zvogëlo" },
        { type: "separator" },
        { role: "togglefullscreen", label: "Ekran i plotë" },
        { role: "toggleDevTools", label: "Mjetet e zhvilluesit" },
      ],
    },
    {
      label: "Ndihmë",
      submenu: [
        { label: `TUFA Business ${app.getVersion()}`, enabled: false },
        { label: "Ruaj regjistrin e gabimeve…", click: async () => {
          const { filePath } = await dialog.showSaveDialog(main!, { defaultPath: "TUFA-regjistri.txt" });
          if (filePath) writeFileSync(filePath, logs.join("\n"));
        } },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

ipcMain.handle("filing", (event, message) => {
  if (!main || event.sender !== main.webContents || !event.senderFrame?.url.startsWith(APP_URL)) return { ok: false, code: "unsupported" };
  return filing.fromApp(message, event.sender);
});
ipcMain.handle("portal-msg", (event, message: Record<string, unknown>) => {
  const url = event.senderFrame?.url ?? "";
  if (message?.type === "filing-page") return filing.onPage(message, event.sender, url);
  if (message?.type === "filing-result") filing.onResult(message, event.sender);
  return undefined;
});
ipcMain.on("portal-reply", (event, id: string, value: unknown) => filing.portalReply(event.sender, id, value));

app.on("second-instance", () => {
  if (main) {
    if (main.isMinimized()) main.restore();
    main.focus();
  }
});

app.whenReady().then(async () => {
  buildMenu();
  createWindow();
  try {
    server = await startServer({ dataDir, sqlDir, port: PORT, nextPort: () => (nextReady ? nextPort : null), log });
    await startNext(server.config.localPassword);
    await main?.loadURL(APP_URL);
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    log(`nisja dështoi: ${err.stack ?? err}`);
    const busy = err.code === "EADDRINUSE";
    await dialog.showMessageBox({
      type: "error",
      message: busy ? "TUFA është hapur tashmë ose porti 47821 është i zënë." : "TUFA nuk u hap.",
      detail: busy
        ? "Mbyllni dritaren tjetër të TUFA-s dhe provoni sërish."
        : `${String(err.message ?? err)}\n\n${logs.filter((l) => /\[web\]|gabim|Error|dështoi/i.test(l)).slice(-12).join("\n")}\n\nRegjistri: ${logFile}`,
    });
    app.quit();
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
app.on("activate", () => {
  if (!main && server) {
    createWindow();
    void main!.loadURL(APP_URL);
  }
});
app.on("before-quit", () => {
  quitting = true;
  next?.kill();
  void server?.close();
});
