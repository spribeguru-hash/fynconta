import { NextRequest, NextResponse } from "next/server";
import { readSession } from "./lib/session";

export function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const publicRoute = path === "/login" || path.startsWith("/api/auth/");
  const session = readSession(request.cookies.get("fynconta_session")?.value);
  if (publicRoute) {
    if (session && path === "/login") return NextResponse.redirect(new URL("/", request.url));
    return NextResponse.next();
  }
  if (session) return NextResponse.next();
  if (path.startsWith("/api/")) return NextResponse.json({ detail: "Inicia sesión para continuar." }, { status: 401 });
  return NextResponse.redirect(new URL("/login", request.url));
}

// Public assets (including the locally hosted Jakarta Sans font) must bypass
// the auth gate. Redirecting a font request to /login makes the browser parse
// HTML as a font and triggers OTS "invalid sfntVersion" errors.
export const config = { matcher: ["/((?!_next/static|_next/image|fonts/|favicon.ico).*)"] };
