/**
 * Preload i dritares kryesore: ura e e-Filing, në vend të shtesës së Chrome.
 * Aplikacioni dërgon po ato mesazhe (window.postMessage, source "tufa-app") dhe merr po ato përgjigje ("tufa-extension").
 * Nuk ekspozohet asnjë API e Node-it te faqja.
 */
import { ipcRenderer } from "electron";

const BRIDGE_VERSION = "1.3.0";
const TYPES = new Set(["filing-login", "filing-otp", "filing-cancel", "filing-capture", "filing-command", "cats-request"]);
const origin = location.origin;
const post = (data: Record<string, unknown>) => window.postMessage({ source: "tufa-extension", ...data }, origin);

window.addEventListener("message", (event) => {
  if (event.origin !== origin) return;
  const data = event.data as Record<string, unknown> | null;
  if (!data || data.source !== "tufa-app" || typeof data.type !== "string") return;
  if (data.type === "ping") return post({ type: "ready", version: BRIDGE_VERSION, desktop: true });
  if (!TYPES.has(data.type) || typeof data.id !== "string") return;
  const message = JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
  delete message.source;
  void ipcRenderer.invoke("filing", message).then(
    (result) => post({ type: data.type === "cats-request" ? "cats-capture" : `${data.type}-result`, id: data.id, result: result ?? { ok: false, code: "unavailable" } }),
    () => post({ type: `${data.type}-result`, id: data.id, result: { ok: false, code: "unavailable" } }),
  );
});

ipcRenderer.on("filing-status", (_event, m: { id: string; code: string }) => post({ type: "filing-status", id: m.id, code: m.code }));
window.addEventListener("DOMContentLoaded", () => post({ type: "ready", version: BRIDGE_VERSION, desktop: true }));
