// Paketa për Mac (Apple Silicon) e ndërtuar në Linux: electron-builder ndërton .app, rcodesign e nënshkruan ad-hoc
// (Apple Silicon kërkon nënshkrim), zip ruan lidhjet simbolike të framework-ëve.
// Pa certifikatë Apple: herën e parë macOS kërkon "Hap" nga menyja e djathtë ose `xattr -cr`.
import { execSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkgDir = join(here, "..");
const { version, productName } = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
const rcodesign = process.env.RCODESIGN ?? "rcodesign";
execSync("npx electron-builder --mac dir --arm64", { cwd: pkgDir, stdio: "inherit" });
const appDir = join(pkgDir, "release", "mac-arm64");
execSync(`"${rcodesign}" sign "${productName}.app"`, { cwd: appDir, stdio: "inherit" });
const zip = join(pkgDir, "release", `TUFA-Business-${version}-mac-arm64.zip`);
rmSync(zip, { force: true });
execSync(`zip -qry "${zip}" "${productName}.app"`, { cwd: appDir, stdio: "inherit" });
console.log(`✓ ${zip}`);
