import { connection } from "next/server";

export async function GET() {
  await connection();
  try {
    const headers: Record<string, string> = {};
    if (process.env.FYNCONTA_BACKEND_TOKEN) {
      headers.Authorization = `Bearer ${process.env.FYNCONTA_BACKEND_TOKEN}`;
    }
    const upstream = await fetch(`${process.env.FYNCONTA_API_URL ?? "http://127.0.0.1:8000"}/statements`, { cache: "no-store", headers });
    return new Response(await upstream.text(), {
      status: upstream.status,
      headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" },
    });
  } catch (error) {
    console.error("Statements proxy request failed:", error instanceof Error ? error.message : "unknown error");
    return Response.json({ detail: "No se pudo consultar el historial de extractos." }, { status: 502 });
  }
}
