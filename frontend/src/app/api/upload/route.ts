import { NextResponse } from "next/server";

export async function POST(request: Request) {
  try {
    const form = await request.formData();
    const upstream = await fetch(`${process.env.FYNCONTA_API_URL ?? "http://127.0.0.1:8000"}/upload`, {
      method: "POST",
      body: form,
      cache: "no-store",
      headers: process.env.FYNCONTA_BACKEND_TOKEN ? { Authorization: `Bearer ${process.env.FYNCONTA_BACKEND_TOKEN}` } : {},
    });
    const payload = await upstream.text();
    return new Response(payload, {
      status: upstream.status,
      headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" },
    });
  } catch {
    return NextResponse.json(
      { detail: "No se pudo conectar con el procesador de extractos." },
      { status: 502 },
    );
  }
}

