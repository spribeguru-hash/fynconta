import { apiHeaders } from "@/lib/session";
type Context = { params: Promise<{ statementId: string; movementId: string }> };

export async function PUT(request: Request, context: Context) {
  try {
    const { statementId, movementId } = await context.params;
    const body = await request.text();
    const headers = { ...apiHeaders(request), "Content-Type": "application/json" };
    const upstream = await fetch(`${process.env.FYNCONTA_API_URL ?? "http://127.0.0.1:8000"}/statements/${encodeURIComponent(statementId)}/movements/${encodeURIComponent(movementId)}/classification`, {
      method: "PUT", cache: "no-store", headers, body,
    });
    return new Response(await upstream.text(), { status: upstream.status, headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" } });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") return Response.json({ detail: "Inicia sesión para continuar." }, { status: 401 });
    return Response.json({ detail: "No se pudo actualizar la cuenta PUC." }, { status: 502 });
  }
}
