import { NextResponse } from "next/server";
import { apiHeaders } from "@/lib/session";

type Context = { params: Promise<{ path: string[] }> };

async function forward(request: Request, context: Context) {
  try {
    const { path } = await context.params;
    const headers = apiHeaders(request);
    const method = request.method;
    const body = method === "GET" ? undefined : await request.text();
    if (body) headers["Content-Type"] = request.headers.get("content-type") ?? "application/json";
    const upstream = await fetch(`${process.env.FYNCONTA_API_URL ?? "http://127.0.0.1:8000"}/accounting/${path.map(encodeURIComponent).join("/")}`, {
      method, headers, body, cache: "no-store",
    });
    return new Response(await upstream.text(), { status: upstream.status, headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" } });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") return NextResponse.json({ detail: "Inicia sesión para continuar." }, { status: 401 });
    return NextResponse.json({ detail: "No se pudo conectar con el contabilizador." }, { status: 502 });
  }
}

export const GET = forward;
export const POST = forward;
export const PUT = forward;
