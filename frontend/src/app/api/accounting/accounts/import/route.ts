import { NextResponse } from "next/server";
import { apiHeaders } from "@/lib/session";

export async function POST(request: Request) {
  try {
    const incoming = await request.formData();
    const file = incoming.get("file");
    if (!(file instanceof File)) return NextResponse.json({ detail: "Selecciona el archivo XLSX del PUC." }, { status: 400 });
    const form = new FormData(); form.append("file",file,file.name);
    const upstream = await fetch(`${process.env.FYNCONTA_API_URL ?? "http://127.0.0.1:8000"}/accounting/accounts/import`, {
      method: "POST", headers: apiHeaders(request), body: form, cache: "no-store",
    });
    return new Response(await upstream.text(), { status: upstream.status, headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" } });
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") return NextResponse.json({ detail: "Inicia sesión para continuar." }, { status: 401 });
    return NextResponse.json({ detail: "No se pudo importar el catálogo PUC." }, { status: 502 });
  }
}
