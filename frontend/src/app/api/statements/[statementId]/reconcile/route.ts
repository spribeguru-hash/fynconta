import { apiHeaders } from "@/lib/session";
type Context = { params: Promise<{ statementId: string }> };

export async function POST(request: Request, context: Context) {
  try {
    const { statementId } = await context.params;
    const incoming = new URL(request.url);
    const upstream = await fetch(
      `${process.env.FYNCONTA_API_URL ?? "http://127.0.0.1:8000"}/statements/${encodeURIComponent(statementId)}/reconcile${incoming.search}`,
      { method: "POST", cache: "no-store", headers: apiHeaders(request) },
    );
    return new Response(await upstream.text(), {
      status: upstream.status,
      headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") return Response.json({ detail: "Inicia sesión para continuar." }, { status: 401 });
    return Response.json({ detail: "No se pudo conectar con el servicio de conciliación." }, { status: 502 });
  }
}
