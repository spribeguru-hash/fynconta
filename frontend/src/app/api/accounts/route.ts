import { connection } from "next/server";
import { apiHeaders } from "@/lib/session";

const backend = process.env.FYNCONTA_API_URL ?? "http://127.0.0.1:8000";

export async function GET(request: Request) {
  await connection();
  try {
    const response = await fetch(`${backend}/accounts`, { cache: "no-store", headers: apiHeaders(request) });
    return Response.json(await response.json(), { status: response.status });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") return Response.json({ detail: "Inicia sesión para continuar." }, { status: 401 });
    return Response.json({ detail: "No se pudieron cargar las cuentas PUC." }, { status: 502 });
  }
}

export async function POST(request: Request) {
  await connection();
  try {
    const response = await fetch(`${backend}/accounts`, {
      method: "POST",
      headers: { ...apiHeaders(request), "Content-Type": "application/json" },
      body: await request.text(),
    });
    return Response.json(await response.json(), { status: response.status });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") return Response.json({ detail: "Inicia sesión para continuar." }, { status: 401 });
    return Response.json({ detail: "No se pudo guardar la cuenta PUC." }, { status: 502 });
  }
}
