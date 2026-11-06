import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function proxy(request: NextRequest) {
  const username = process.env.FYNCONTA_USERNAME;
  const password = process.env.FYNCONTA_PASSWORD;
  if (!username || !password) {
    if (process.env.NODE_ENV !== "production") return NextResponse.next();
    return new NextResponse("FynConta authentication is not configured.", { status: 503 });
  }

  const authorization = request.headers.get("authorization") ?? "";
  const encoded = authorization.startsWith("Basic ") ? authorization.slice(6) : "";
  let supplied = "";
  try { supplied = Buffer.from(encoded, "base64").toString("utf8"); } catch { /* challenge below */ }
  const separator = supplied.indexOf(":");
  const valid = separator >= 0
    && safeEqual(supplied.slice(0, separator), username)
    && safeEqual(supplied.slice(separator + 1), password);
  if (valid) return NextResponse.next();

  return new NextResponse("Autenticación requerida.", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="FynConta", charset="UTF-8"' },
  });
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
