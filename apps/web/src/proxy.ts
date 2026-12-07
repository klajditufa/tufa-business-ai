import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

/**
 * Proxy (ish-middleware) · rifreskon sesionin Supabase dhe mbron rrugët /app dhe /onboarding.
 * Verifikimi i anëtarësisë për subjektin aktiv bëhet në layout-in e /app/[companyId] (me RLS), jo këtu.
 */
const PUBLIC_PATHS = ["/login", "/register", "/forgot-password", "/invite", "/auth", "/api/sync", "/_next", "/favicon.ico", "/manifest.webmanifest", "/icons"];

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (cookiesToSet) => {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        },
      },
    },
  );

  // getUser() verifikon token-in me serverin e Auth (jo vetëm cookie-n)
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname } = request.nextUrl;
  const isPublic = PUBLIC_PATHS.some((p) => pathname.startsWith(p));

  // Programi desktop: një përdorues lokal, hyrja bëhet vetë me fjalëkalimin që mban programi
  // (TUFA_LOCAL_*, vendosur nga apps/desktop në nisje; nuk arrin kurrë në shfletues).
  if (!user && process.env.NEXT_PUBLIC_TUFA_DESKTOP === "1" && process.env.TUFA_LOCAL_EMAIL && process.env.TUFA_LOCAL_PASSWORD) {
    const { error } = await supabase.auth.signInWithPassword({ email: process.env.TUFA_LOCAL_EMAIL, password: process.env.TUFA_LOCAL_PASSWORD });
    if (!error) {
      const url = request.nextUrl.clone();
      if (pathname === "/login" || pathname === "/register" || pathname === "/") url.pathname = "/app";
      const redirect = NextResponse.redirect(url);
      response.cookies.getAll().forEach((c) => redirect.cookies.set(c));
      return redirect;
    }
  }

  if (!user && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    // Ruhet edhe query-ja (p.sh. kapja nga shtesa e-Filing), që pas hyrjes të vazhdohet aty ku ishte.
    url.searchParams.set("next", pathname + request.nextUrl.search);
    return NextResponse.redirect(url);
  }

  if (user && (pathname === "/login" || pathname === "/register")) {
    const url = request.nextUrl.clone();
    url.pathname = "/app";
    url.search = "";
    return NextResponse.redirect(url);
  }

  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icons/|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
