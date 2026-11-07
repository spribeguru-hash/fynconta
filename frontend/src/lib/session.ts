import { createHmac, timingSafeEqual } from "node:crypto";

export type SessionUser = { id: number; email: string };

export function readSession(token: string | undefined): SessionUser | null {
  if (!token) return null;
  const secret = process.env.FYNCONTA_SESSION_SECRET ?? process.env.FYNCONTA_BACKEND_TOKEN;
  if (!secret) return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra) return null;
  const expected = createHmac("sha256", secret).update(payload).digest("base64url");
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!Number.isSafeInteger(parsed.sub) || parsed.sub < 1 || parsed.exp <= Date.now() / 1000) return null;
    return { id: parsed.sub, email: String(parsed.email) };
  } catch { return null; }
}

export function apiHeaders(request: Request): Record<string, string> {
  const user = readSession(request.headers.get("cookie")?.match(/(?:^|;\s*)fynconta_session=([^;]+)/)?.[1]);
  if (!user) throw new Error("UNAUTHORIZED");
  return {
    ...(process.env.FYNCONTA_BACKEND_TOKEN ? { Authorization: `Bearer ${process.env.FYNCONTA_BACKEND_TOKEN}` } : {}),
    "X-FynConta-User-Id": String(user.id),
  };
}
