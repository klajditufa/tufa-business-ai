/**
 * e-Filing brenda programit (si "shfletuesi i menaxhuar" i cis-client-2 dhe shërbimi i shtesës "TUFA · e-Filing"):
 * portali hapet në një dritare të veçantë të programit (sesion i veçantë, i ruajtur), ku punojnë po ato skripte si
 * te shtesa (portal.js, capture.js, login.js). Aplikacioni flet me të me të njëjtat mesazhe si me shtesën.
 *  - Hyrja: klikohet "e-Albania", zgjidhet "Biznes", plotësohen NUIS + fjalëkalimi NJË herë; OTP nga përdoruesi;
 *    CAPTCHA nuk prekët; hyrja e vjetër e e-Filing nuk plotësohet kurrë. Fjalëkalimi mbahet vetëm në kujtesë.
 *  - Asnjë deklaratë nuk dorëzohet dhe asnjë pagesë nuk bëhet nga programi.
 */
import { BrowserWindow, session, shell, type WebContents } from "electron";
import { randomUUID } from "node:crypto";

const PORTAL_URL = "https://efiling.tatime.gov.al/cats_public/";
const AUTH_HOSTS = new Set(["e-albania.gov.al", "auth.e-albania.gov.al", "e-albania.al"]);
const NIPT = /^[A-Z]\d{8}[A-Z]$/;
const ID = /^[0-9a-zA-Z-]{8,64}$/;
const JOB_MS = 4 * 60 * 1000;
export const BRIDGE_VERSION = "1.3.0";

export function isPortalUrl(value: string) {
  try {
    const url = new URL(value);
    return !url.username && !url.password && url.origin === "https://efiling.tatime.gov.al" && url.pathname.startsWith("/cats_public/");
  } catch {
    return false;
  }
}

export function isAuthenticationUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.port || url.username || url.password) return false;
    return (
      AUTH_HOSTS.has(url.hostname) &&
      (/^\/(?:fpsts|ipsts)(?:\/|$)/i.test(url.pathname) ||
        (url.hostname === "auth.e-albania.gov.al" && url.pathname.startsWith("/realms/govgateway/")) ||
        (url.hostname === "e-albania.al" && url.pathname.startsWith("/auth/")))
    );
  } catch {
    return false;
  }
}

/** Faqe që lejohen në dritaren e portalit; çdo gjë tjetër hapet në shfletuesin e kompjuterit. */
function allowedInPortal(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.hostname === "efiling.tatime.gov.al" || AUTH_HOSTS.has(url.hostname) || url.hostname.endsWith(".e-albania.gov.al"));
  } catch {
    return false;
  }
}

type Job = {
  id: string;
  app: WebContents;
  nipt: string;
  username: string;
  password: string;
  clickedFederation: boolean;
  entered: boolean;
  manual: boolean;
  code: string | null;
  otpTries: number;
  otpSubmitted: boolean;
  deadline: number;
};

type Message = Record<string, unknown> & { type?: string };

export class FilingBridge {
  private portal: BrowserWindow | null = null;
  private job: Job | null = null;
  private pending = new Map<string, (value: unknown) => void>();

  constructor(
    private preload: string,
    private icon?: string,
  ) {}

  // ---------------------------------------------------------------------
  // Dritarja e portalit
  // ---------------------------------------------------------------------
  private portalWindow(show = true): BrowserWindow {
    if (this.portal && !this.portal.isDestroyed()) {
      if (show) {
        if (this.portal.isMinimized()) this.portal.restore();
        this.portal.show();
        this.portal.focus();
      }
      return this.portal;
    }
    const ses = session.fromPartition("persist:efiling");
    // Si Chrome i zakonshëm (pa "Electron" në user agent)
    ses.setUserAgent(ses.getUserAgent().replace(/\s(?:Electron|tufa-desktop|TUFA Business)\/\S+/gi, ""));
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    const win = new BrowserWindow({
      width: 1200,
      height: 860,
      title: "e-Filing · TUFA",
      icon: this.icon,
      show,
      autoHideMenuBar: true,
      webPreferences: { preload: this.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, session: ses, spellcheck: false },
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (allowedInPortal(url)) void win.loadURL(url);
      else if (/^https?:/.test(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
    win.webContents.on("will-navigate", (event, url) => {
      if (!allowedInPortal(url)) {
        event.preventDefault();
        if (/^https?:/.test(url)) void shell.openExternal(url);
      }
    });
    win.on("closed", () => {
      this.portal = null;
      if (this.job) this.finish("closed");
      for (const [, resolve] of this.pending) resolve({ ok: false, code: "nopage" });
      this.pending.clear();
    });
    this.portal = win;
    return win;
  }

  /** "Hap portalin e-Filing" nga aplikacioni. */
  openPortal(url = PORTAL_URL) {
    const win = this.portalWindow(true);
    if (!win.webContents.getURL() || !isPortalUrl(win.webContents.getURL()) || url !== PORTAL_URL) void win.loadURL(allowedInPortal(url) ? url : PORTAL_URL);
  }

  /** Komandë te skriptet e faqes së portalit (si chrome.tabs.sendMessage). */
  private ask(message: Message, timeout = 20000): Promise<{ ok: boolean; code?: string; [k: string]: unknown }> {
    const win = this.portal;
    if (!win || win.isDestroyed()) return Promise.resolve({ ok: false, code: "nopage" });
    const id = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, code: "login" });
      }, timeout);
      this.pending.set(id, (value) => {
        clearTimeout(timer);
        resolve((value as { ok: boolean }) ?? { ok: false, code: "login" });
      });
      win.webContents.send("portal-cmd", { id, message });
    });
  }

  /** Përgjigjja e skripteve të portalit për një komandë. */
  portalReply(sender: WebContents, id: string, value: unknown) {
    if (!this.portal || sender !== this.portal.webContents) return;
    this.pending.get(id)?.(value);
    this.pending.delete(id);
  }

  // ---------------------------------------------------------------------
  // Hyrja (si worker.js i shtesës)
  // ---------------------------------------------------------------------
  private notify(code: string) {
    const job = this.job;
    if (job && !job.app.isDestroyed()) job.app.send("filing-status", { id: job.id, code });
  }

  private finish(code: string) {
    this.notify(code);
    if (this.job) this.job.password = "";
    this.job = null;
  }

  private current(): Job | null {
    if (this.job && Date.now() > this.job.deadline) this.finish("unavailable");
    return this.job;
  }

  private startLogin(m: Message, app: WebContents) {
    const id = String(m.id ?? "");
    const nipt = String(m.nipt ?? "");
    const username = String(m.username ?? "").trim().toUpperCase();
    const password = String(m.password ?? "");
    if (!ID.test(id) || !NIPT.test(nipt) || !password || password.length > 256) return { ok: false, code: "credentials" };
    if (username !== nipt) return { ok: false, code: "credentials" };
    if (this.job) this.finish("cancelled");
    this.job = { id, app, nipt, username, password, clickedFederation: false, entered: false, manual: false, code: null, otpTries: 0, otpSubmitted: false, deadline: Date.now() + JOB_MS };
    const win = this.portalWindow(true);
    void win.loadURL(PORTAL_URL);
    this.notify("connecting");
    return { ok: true };
  }

  /** Vëzhgimi nga capture.js (portali) ose login.js (e-Albania). */
  onPage(m: Message, sender: WebContents, url: string) {
    const job = this.current();
    if (!job) return { action: "none" };
    if (!this.portal || sender !== this.portal.webContents) return { action: "none" };

    if (m.where === "portal" && isPortalUrl(url)) {
      const taxpayer = typeof m.taxpayer === "string" ? m.taxpayer.toUpperCase() : null;
      if (taxpayer && !m.hasPassword) {
        this.finish(taxpayer === job.nipt ? "authenticated" : "taxpayer");
        return { action: "done" };
      }
      if (typeof m.federation === "string" && isAuthenticationUrl(m.federation) && !job.clickedFederation && !job.entered && !job.manual) {
        job.clickedFederation = true;
        return { action: "click-federation" };
      }
      if (m.final) {
        this.finish(m.hasPassword ? (job.entered ? "credentials" : "login") : "portal");
        return { action: "done" };
      }
      return { action: "wait" };
    }

    if (m.where === "auth" && isAuthenticationUrl(url)) {
      if (m.captcha) {
        job.password = "";
        job.manual = true;
        this.notify("captcha");
        return { action: "done" };
      }
      if (m.otp) {
        if (job.code) {
          const code = job.code;
          job.code = null;
          job.otpSubmitted = true;
          return { action: "otp", code };
        }
        const wrong = job.otpSubmitted;
        job.otpSubmitted = false;
        this.notify(wrong ? "otp-wrong" : "otp");
        return { action: "done" };
      }
      if (m.password) {
        if (job.entered) {
          this.finish("credentials");
          return { action: "done" };
        }
        if (job.manual || !job.password) return { action: "done" };
        const fill = { action: "fill", username: job.username, password: job.password };
        job.entered = true;
        job.password = "";
        return fill;
      }
      if (m.error) {
        this.finish("unavailable");
        return { action: "done" };
      }
      if (m.final) {
        this.finish("unsupported");
        return { action: "done" };
      }
      return { action: "wait" };
    }
    return { action: "none" };
  }

  onResult(m: Message, sender: WebContents) {
    if (!this.current() || !this.portal || sender !== this.portal.webContents) return;
    const allowed = ["unsupported", "login", "credentials", "unavailable"];
    this.finish(allowed.includes(String(m.code)) ? String(m.code) : "unsupported");
  }

  private onOtp(m: Message) {
    const job = this.current();
    if (!job || job.id !== m.id) return { ok: false, code: "expired" };
    const code = String(m.code ?? "");
    if (!/^\d{4,8}$/.test(code)) return { ok: false, code: "otp" };
    if (job.otpTries >= 3) {
      this.finish("otp-failed");
      return { ok: false, code: "otp-failed" };
    }
    job.code = code;
    job.otpTries += 1;
    this.notify("verifying");
    this.portal?.webContents.send("portal-cmd", { id: "", message: { type: "filing-otp-ready" } });
    return { ok: true };
  }

  private async onCommand(m: Message) {
    const nipt = String(m.nipt ?? "");
    if (!NIPT.test(nipt)) return { ok: false, code: "taxpayer" };
    if (!this.portal || this.portal.isDestroyed()) return { ok: false, code: "nopage" };
    const payload = (m.payload && typeof m.payload === "object" ? m.payload : {}) as Record<string, unknown>;
    if (m.kind === "focus") {
      this.portalWindow(true);
      return { ok: true };
    }
    if (m.kind === "capture") return this.ask({ type: "filing-portal", kind: "capture", nipt });
    if (m.kind === "apply") {
      if (typeof payload.revision !== "string" || !payload.edits || typeof payload.edits !== "object") return { ok: false, code: "unsupported" };
      return this.ask({ type: "filing-portal", kind: "apply", nipt, payload: { revision: payload.revision, edits: payload.edits } });
    }
    if (m.kind === "navigate") {
      if (typeof payload.revision !== "string" || typeof payload.key !== "string") return { ok: false, code: "unsupported" };
      const target = await this.ask({ type: "filing-portal", kind: "destination", nipt, payload: { revision: payload.revision, key: payload.key } });
      if (!target.ok || typeof target.url !== "string" || !isPortalUrl(target.url)) return target.ok ? { ok: false, code: "unsupported" } : target;
      const win = this.portal;
      await new Promise<void>((resolve) => {
        const done = () => resolve();
        win.webContents.once("did-finish-load", done);
        setTimeout(done, 30000);
        void win.loadURL(target.url as string);
      });
      await new Promise((r) => setTimeout(r, 600));
      return this.ask({ type: "filing-portal", kind: "capture", nipt });
    }
    return { ok: false, code: "unsupported" };
  }

  /** Mesazhet nga aplikacioni (si ura bridge.js → shërbimi i shtesës). */
  async fromApp(m: Message, app: WebContents): Promise<unknown> {
    switch (m.type) {
      case "filing-login":
        return this.startLogin(m, app);
      case "filing-otp":
        return this.onOtp(m);
      case "filing-cancel":
        if (this.job && this.job.id === m.id) this.finish("cancelled");
        return { ok: true };
      case "filing-command":
        return this.onCommand(m);
      case "filing-capture": {
        const r = await this.onCommand({ ...m, kind: "capture" });
        return r;
      }
      case "cats-request":
        return { ok: false, code: "expired" };
      default:
        return { ok: false, code: "unsupported" };
    }
  }
}
