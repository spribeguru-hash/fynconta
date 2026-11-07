import { NextResponse } from "next/server";

const api = () => process.env.FYNCONTA_API_URL ?? "http://127.0.0.1:8000";

export async function POST(request: Request, context: { params: Promise<{ action: string }> }) {
  const { action } = await context.params;
  if (action === "logout") {
    const response = NextResponse.json({ ok: true });
    response.cookies.set("fynconta_session", "", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 0 });
    return response;
  }
  if (action !== "login" && action !== "register") return NextResponse.json({ detail: "Acción no válida." }, { status: 404 });
  try {
    const upstream = await fetch(`${api()}/auth/${action}`, {
      method: "POST", headers: { "Content-Type": "application/json", ...(process.env.FYNCONTA_BACKEND_TOKEN ? { Authorization: `Bearer ${process.env.FYNCONTA_BACKEND_TOKEN}` } : {}) },
      body: await request.text(), cache: "no-store",
    });
    const data = await upstream.json();
    if (!upstream.ok) return NextResponse.json(data, { status: upstream.status });
    const response = NextResponse.json({ user: data.user });
    response.cookies.set("fynconta_session", data.token, {
      httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 7 * 86400,
    });
    return response;
  } catch {
    return NextResponse.json({ detail: "No se pudo conectar con el servicio de acceso." }, { status: 502 });
  }
}
