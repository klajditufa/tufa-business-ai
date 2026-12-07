/**
 * Preload i dritares së portalit e-Filing: ekzekuton po ato skripte si shtesa "TUFA · e-Filing"
 * (portal.js, capture.js, login.js) në botën e izoluar të faqes, me një `chrome.runtime` që flet me programin.
 */
import { ipcRenderer } from "electron";
// Skriptet e shtesës, të mbështjella si funksione nga scripts/build-main.mjs (pa eval)
import { runLogin, runPortal } from "./portal-scripts.generated";

type Listener = (message: unknown, sender: unknown, reply: (value: unknown) => void) => boolean | void;
const listeners: Listener[] = [];

const chromeShim = {
  runtime: {
    id: "tufa-desktop",
    getManifest: () => ({ version: "1.3.0" }),
    sendMessage(message: unknown, callback?: (value: unknown) => void) {
      const p = ipcRenderer.invoke("portal-msg", message);
      if (callback) p.then(callback, () => callback(undefined));
      return p;
    },
    onMessage: { addListener: (fn: Listener) => listeners.push(fn) },
  },
};
(globalThis as unknown as { chrome: unknown }).chrome = chromeShim;

ipcRenderer.on("portal-cmd", (_event, { id, message }: { id: string; message: unknown }) => {
  let answered = false;
  const reply = (value: unknown) => {
    if (answered || !id) return;
    answered = true;
    ipcRenderer.send("portal-reply", id, value);
  };
  for (const fn of listeners) fn(message, { id: "tufa-desktop" }, reply);
});

const isPortal = () => location.origin === "https://efiling.tatime.gov.al" && location.pathname.startsWith("/cats_public/");
function run() {
  // Si content_scripts të manifestit: portal.js + capture.js në e-Filing, login.js në e-Albania
  if (isPortal()) runPortal();
  else runLogin();
}
if (document.readyState === "loading") window.addEventListener("DOMContentLoaded", () => setTimeout(run, 50));
else setTimeout(run, 50);
