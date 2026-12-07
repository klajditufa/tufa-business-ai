// Instaluesi për Windows pa wine: electron-builder ndërton dosjen (win-unpacked), resedit vendos ikonën dhe
// të dhënat e versionit te .exe, makensis (Linux) krijon instaluesin. Çinstaluesi shkruhet gjatë instalimit.
import { execSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as ResEdit from "resedit";

const here = dirname(fileURLToPath(import.meta.url));
const pkgDir = join(here, "..");
const { version, productName } = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));

execSync("npx electron-builder --win dir --x64", { cwd: pkgDir, stdio: "inherit" });

// Ikona dhe versioni i TUFA Business.exe
const exePath = join(pkgDir, "release", "win-unpacked", `${productName}.exe`);
const exe = ResEdit.NtExecutable.from(readFileSync(exePath), { ignoreCert: true });
const res = ResEdit.NtExecutableResource.from(exe);
const ico = ResEdit.Data.IconFile.from(readFileSync(join(pkgDir, "resources", "icon.ico")));
for (const group of ResEdit.Resource.IconGroupEntry.fromEntries(res.entries)) {
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, group.id, group.lang, ico.icons.map((i) => i.data));
}
const [vi] = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
if (vi) {
  const [a, b, c] = version.split(".").map(Number);
  vi.setFileVersion(a, b, c, 0, 1033);
  vi.setProductVersion(a, b, c, 0, 1033);
  vi.setStringValues({ lang: 1033, codepage: 1200 }, { ProductName: productName, FileDescription: productName, CompanyName: "TUFA Consult", OriginalFilename: `${productName}.exe`, InternalName: productName, LegalCopyright: "© TUFA Consult" });
  vi.outputToResourceEntries(res.entries);
}
res.outputResource(exe);
writeFileSync(exePath, Buffer.from(exe.generate()));

// makensis nga cache-i i electron-builder
const cache = join(homedir(), ".cache", "electron-builder");
const nsisRoot = readdirSync(cache).filter((d) => /^nsis-\d/.test(d)).map((d) => join(cache, d)).find((d) => existsSync(d));
const nsisDir = readdirSync(nsisRoot).map((d) => join(nsisRoot, d)).find((d) => existsSync(join(d, "linux", "makensis")));
execSync(`"${join(nsisDir, "linux", "makensis")}" -V2 -DVERSION=${version} installer.nsi`, { cwd: pkgDir, stdio: "inherit", env: { ...process.env, NSISDIR: nsisDir } });
console.log(`✓ release/TUFA-Business-Setup-${version}.exe`);
