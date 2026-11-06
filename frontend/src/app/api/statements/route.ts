export async function GET() {
  try {
    const upstream = await fetch(`${process.env.FYNCONTA_API_URL ?? "http://127.0.0.1:8000"}/statements`, { cache: "no-store", headers: process.env.FYNCONTA_BACKEND_TOKEN ? { Authorization: `Bearer ${process.env.FYNCONTA_BACKEND_TOKEN}` } : {} });
    return new Response(await upstream.text(), {
      status: upstream.status,
      headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" },
    });
  } catch {
    return Response.json({ detail: "No se pudo consultar el historial de extractos." }, { status: 502 });
  }
}
