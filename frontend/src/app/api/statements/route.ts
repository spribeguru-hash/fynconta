import { connection } from "next/server";
import { apiHeaders } from "@/lib/session";

export async function GET(request: Request) {
  await connection();
  try {
    const headers = apiHeaders(request);
    const upstream = await fetch(`${process.env.FYNCONTA_API_URL ?? "http://127.0.0.1:8000"}/statements`, { cache: "no-store", headers });
    return new Response(await upstream.text(), {
      status: upstream.status,
      headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") return Response.json({ detail: "Inicia sesión para continuar." }, { status: 401 });
    console.error("Statements proxy request failed:", error instanceof Error ? error.message : "unknown error");
    return Response.json({ detail: "No se pudo consultar el historial de extractos." }, { status: 502 });
  }
}
