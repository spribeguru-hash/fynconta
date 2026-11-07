import { apiHeaders } from "@/lib/session";
type Context = { params: Promise<{ reconciliationId: string }> };

export async function POST(request: Request, context: Context) {
  try {
    const { reconciliationId } = await context.params;
    const body = await request.text();
    const upstream = await fetch(`${process.env.FYNCONTA_API_URL ?? "http://127.0.0.1:8000"}/reconciliations/${encodeURIComponent(reconciliationId)}/match`, {
      method: "POST", body, cache: "no-store", headers: { ...apiHeaders(request), "Content-Type": "application/json" },
    });
    return new Response(await upstream.text(), {
      status: upstream.status,
      headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") return Response.json({ detail: "Inicia sesión para continuar." }, { status: 401 });
    return Response.json({ detail: "No se pudo conectar con el servicio de conciliación." }, { status: 502 });
  }
}
