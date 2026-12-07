/** Faqja e hyrjes së parë: fillim nga e para ose import nga TUFA online. HTML i pavarur (pa Next). */
export function welcomePage(): string {
  return `<!doctype html>
<html lang="sq"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>TUFA Business</title>
<style>
:root{--bg:#f4f5f7;--card:#fff;--text:#1b1d23;--dim:#6b7080;--border:#e3e5ea;--primary:#4c6ef5;--primary-h:#4263eb;--red:#e03131;--teal:#0ca678;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
@media (prefers-color-scheme:dark){:root{--bg:#141517;--card:#1f2024;--text:#e9eaee;--dim:#9a9ead;--border:#2e3036}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);display:flex;min-height:100vh;align-items:flex-start;justify-content:center;padding:7vh 16px}
.card{background:var(--card);border:1px solid var(--border);border-radius:16px;padding:32px;width:100%;max-width:560px;box-shadow:0 1px 3px rgba(0,0,0,.05)}
h1{font-size:26px;margin:0 0 6px}p{margin:0;color:var(--dim);line-height:1.5}
.seg{display:flex;background:var(--bg);border-radius:10px;padding:4px;margin:22px 0 18px}
.seg button{flex:1;border:0;background:transparent;padding:9px;border-radius:8px;font:600 14px inherit;color:var(--dim);cursor:pointer}
.seg button.on{background:var(--card);color:var(--text);box-shadow:0 1px 2px rgba(0,0,0,.1)}
label{display:block;font-weight:600;font-size:14px;margin:14px 0 6px}
input{width:100%;padding:10px 12px;border:1px solid var(--border);border-radius:8px;font:15px inherit;background:var(--card);color:var(--text)}
input:focus{outline:2px solid var(--primary);border-color:transparent}
.btn{width:100%;margin-top:20px;padding:12px;border:0;border-radius:8px;background:var(--primary);color:#fff;font:600 15px inherit;cursor:pointer}
.btn:hover{background:var(--primary-h)}.btn:disabled{opacity:.6;cursor:default}
.note{font-size:12px;color:var(--dim);margin-top:18px;padding-top:14px;border-top:1px solid var(--border);line-height:1.5}
.err{color:var(--red);font-size:14px;margin-top:12px;min-height:1em}
.bar{height:8px;background:var(--bg);border-radius:4px;overflow:hidden;margin-top:16px}.bar div{height:100%;width:0;background:var(--primary);transition:width .3s}
.log{font-size:13px;color:var(--dim);margin-top:10px;max-height:180px;overflow:auto}
.hide{display:none}
</style></head>
<body><main class="card">
<h1>Mirë se vini në TUFA Business</h1>
<p>Programi punon në këtë kompjuter: të dhënat ruhen këtu, pa server në internet.</p>
<div class="seg" role="tablist">
  <button id="t-new" class="on" type="button">Fillo nga e para</button>
  <button id="t-imp" type="button">Importo nga TUFA online</button>
</div>
<form id="f-new">
  <p>Shkruani emrin tuaj. Subjektet i shtoni pastaj me certifikatën e fiskalizimit ose me NIPT.</p>
  <label for="name">Emri dhe mbiemri</label><input id="name" autocomplete="name" required maxlength="120">
  <label for="email">Email (opsional)</label><input id="email" type="email" autocomplete="email" placeholder="une@tufa.local">
  <button class="btn" type="submit">Hap programin</button>
</form>
<form id="f-imp" class="hide">
  <p>Hyni një herë me llogarinë tuaj të TUFA online. Subjektet, faturat, deklarimet, listëpagesat dhe dokumentet kopjohen në këtë kompjuter. Fjalëkalimi nuk ruhet.</p>
  <label for="iemail">Email i TUFA online</label><input id="iemail" type="email" autocomplete="username" required>
  <label for="ipass">Fjalëkalimi</label><input id="ipass" type="password" autocomplete="current-password" required>
  <button class="btn" type="submit">Importo dhe hap programin</button>
  <div id="prog" class="hide"><div class="bar"><div id="barv"></div></div><div id="step" class="log"></div></div>
</form>
<div id="err" class="err" role="alert"></div>
<div class="note">Certifikatat e fiskalizimit dhe fjalëkalimet e e-Albania mbeten vetëm në këtë kompjuter. Kopje rezervë: dosja e të dhënave të programit.</div>
</main>
<script>
const $ = (id) => document.getElementById(id);
function tab(imp){ $("t-new").classList.toggle("on", !imp); $("t-imp").classList.toggle("on", imp); $("f-new").classList.toggle("hide", imp); $("f-imp").classList.toggle("hide", !imp); $("err").textContent = ""; }
$("t-new").onclick = () => tab(false); $("t-imp").onclick = () => tab(true);
async function post(path, body){ const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || "Diçka nuk shkoi."); return j; }
$("f-new").onsubmit = async (e) => { e.preventDefault(); const b = e.submitter; b.disabled = true; try { await post("/desktop/api/setup", { full_name: $("name").value, email: $("email").value }); location.href = "/app"; } catch (x) { $("err").textContent = x.message; b.disabled = false; } };
$("f-imp").onsubmit = async (e) => {
  e.preventDefault(); const b = e.submitter; b.disabled = true; $("err").textContent = "";
  try { await post("/desktop/api/import", { email: $("iemail").value, password: $("ipass").value }); $("ipass").value = ""; $("prog").classList.remove("hide"); }
  catch (x) { $("err").textContent = x.message; b.disabled = false; return; }
  const timer = setInterval(async () => {
    const s = await (await fetch("/desktop/api/import-status")).json();
    if (!s) return;
    $("barv").style.width = (s.done || 0) + "%";
    $("step").innerHTML = [s.step].concat((s.tables || []).filter(t => t.rows || t.error).map(t => t.name + ": " + (t.error ? "nuk u lexua" : t.rows))).map(x => "<div>" + x.replace(/</g, "&lt;") + "</div>").join("");
    if (s.error) { clearInterval(timer); $("err").textContent = s.error; b.disabled = false; }
    if (s.finished) { clearInterval(timer); location.href = "/app"; }
  }, 700);
};
</script></body></html>`;
}
