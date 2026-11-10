import { connection } from "next/server";
import { apiHeaders } from "@/lib/session";

export async function DELETE(request: Request, context: { params: Promise<{ accountCode: string }> }) {
  await connection();
  try {
    const { accountCode } = await context.params;
    const response = await fetch(`${process.env.FYNCONTA_API_URL ?? "http://127.0.0.1:8000"}/accounts/${encodeURIComponent(accountCode)}`, {
      method: "DELETE",
      cache: "no-store",
      headers: apiHeaders(request),
    });
    return Response.json(await response.json(), { status: response.status });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") return Response.json({ detail: "Inicia sesión para continuar." }, { status: 401 });
    return Response.json({ detail: "No se pudo quitar la cuenta PUC." }, { status: 502 });
  }
}
