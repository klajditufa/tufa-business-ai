# TUFA Business · programi desktop (Mac + Windows)

TUFA Business AI si program i instaluar: të dhënat ruhen në kompjuter, pa Vercel dhe pa Supabase.

## Si punon
- **Baza:** Postgres i plotë në WebAssembly ([PGlite](https://pglite.dev)) në dosjen e programit
  (`~/Library/Application Support/TUFA Business/data` në Mac, `%APPDATA%\TUFA Business\data` në Windows).
  Në nisje aplikohen `src/sql/00_desktop_shim.sql` (rolet, `auth`, `storage` si Supabase) dhe
  `supabase/migrations` + seed-et 01–02, pa ndryshim. Testet RLS (`supabase/tests/10_rls_isolation.sql`) kalojnë edhe në PGlite.
- **Serveri lokal** (`src/server.ts`, vetëm `127.0.0.1:47821`): `/rest/v1` (nëngrup PostgREST për supabase-js,
  `src/rest.ts`), `/auth/v1` (një përdorues lokal, JWT me çelës të këtij kompjuteri), `/storage/v1` (skedarët në disk,
  RLS e bucket-it `documents`), `/desktop/*` (hyrja e parë dhe importi), pjesa tjetër → aplikacioni Next.js.
- **Aplikacioni:** i njëjti `apps/web`, i ndërtuar me `TUFA_DESKTOP=1` (Next standalone) dhe i nisur si proces i veçantë.
  Hyrja bëhet vetë (`proxy.ts`) me fjalëkalimin lokal që mban programi.
- **e-Filing:** portali hapet në dritaren e vet të programit; po ato skripte si shtesa e Chrome (`portal.js`, `capture.js`,
  `login.js`) punojnë përmes `src/electron/preload-portal.ts`, dhe aplikacioni flet me to si me shtesën.
- **Importi një herë** nga TUFA online (`src/importer.ts`): hyrje me llogarinë online, kopjohet ajo që RLS lejon,
  bashkë me dokumentet. Fjalëkalimi nuk ruhet; sekretet e Vault nuk lexohen.

## Ndërtimi
```sh
pnpm install
pnpm --filter @tufa/desktop dist:win   # release/TUFA-Business-Setup-<v>.exe (makensis, pa wine)
RCODESIGN=/rruga/rcodesign pnpm --filter @tufa/desktop dist:mac   # release/TUFA-Business-<v>-mac-arm64.zip
```
Testet: `npx tsx test/migrate.mts` (migrimet + RLS në PGlite), `test/supabase-js.mts`, `test/import.mts`
(kërkojnë `node scripts/build-web.mjs` dhe `npx tsx test/run-local.mts`).

## Kufizime të njohura
- Pa certifikatë Apple/Windows: herën e parë sistemi paralajmëron (Mac: djathtas → Hap, ose `xattr -cr`;
  Windows: "Më shumë informacion → Ekzekuto gjithsesi").
- Përditësimet instalohen me dorë (instaluesi i ri mbi të vjetrin; të dhënat mbeten).
- Porti 47821 duhet të jetë i lirë (një dritare TUFA në një kohë).
