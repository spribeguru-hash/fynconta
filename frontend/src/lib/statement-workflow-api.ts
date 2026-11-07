import type { ExtractResult } from "@/lib/statement-types";

export async function apiError(response: Response): Promise<string> {
  try {
    const data = await response.json();
    return data.detail ?? data.error ?? "No se pudo completar la operación.";
  } catch {
    return "No se pudo completar la operación.";
  }
}

export async function refreshSavedStatement(statementId: number): Promise<ExtractResult> {
  const response = await fetch(`/api/statements/${statementId}`, { cache: "no-store" });
  if (!response.ok) throw new Error(await apiError(response));
  return await response.json() as ExtractResult;
}
