"use client";

import ExcelJS from "exceljs";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUpRight, Building2, Check,
  ChevronDown, CircleAlert, FileSpreadsheet, FileText, Landmark, LoaderCircle,
  Search, ShieldCheck, Sparkles, Wallet, X,
} from "lucide-react";
import { ChangeEvent, DragEvent, useEffect, useMemo, useRef, useState } from "react";

type Bank = "bancolombia" | "nequi" | "bbva";
type Movement = { date: string; description: string; branch?: string; document?: string; debit: number; credit: number; balance: number | null };
type SummaryRow = { label: string; count?: string; value: string };
type DetailPanel = { title: string; rows: { label: string; value: string }[] };
type ExtractResult = {
  bank: Bank; filename: string; pages: number; count: number; transactions: Movement[];
  summary: Record<string, number>; header: Record<string, string>;
  presentation: { document_title: string; summary_title: string; header_panels: DetailPanel[]; summary_rows: SummaryRow[] };
  verification: { status: string; difference: number | null; missing_header_fields: string[] };
  persistence?: { status: string; statement_id?: number; already_saved?: boolean; detail?: string; reason?: string };
  reconciliation?: { status: string; statement_id?: number; reason?: string };
};
type ReconciliationResult = {
  reconciliation_id: number; statement_id: number; status: string; matches: number; automatic_matches_this_run: number;
  unmatched_bank_count: number; unmatched_ledger_count: number; bank_closing_balance: number | null;
  bank_opening_balance: number | null; bank_movement_total: number; bank_calculated_closing_balance: number | null; bank_rollforward_difference: number | null;
  book_opening_balance: number | null; book_movement_total: number; book_calculated_closing_balance: number | null; book_rollforward_difference: number | null;
  book_closing_balance: number | null; opening_balance_difference: number | null; difference: number | null;
  balance_checks: Record<string, boolean | null>;
  matched_pairs: { bank_movement_id: number; bank_date: string | null; bank_description: string; bank_reference: string; debit_amount: number; credit_amount: number; book_date: string; book_description: string; book_reference: string; signed_amount: number; match_method: "automatic" | "manual"; confidence: number }[];
  unmatched_bank: { id: number; raw_date: string; movement_date?: string | null; document_reference?: string; description: string; debit_amount: number; credit_amount: number }[];
  unmatched_ledger: { id: number; entry_date: string; description: string; reference?: string; signed_amount: number }[];
  adjustment_proposals: { id: number; description: string; amount: number; status: string; posting_status?: string; accounting_document_number?: string | null; document_type?: string | null }[];
};
type StatementListItem = { id: number; bank: Bank; source_filename: string; customer_name: string | null; period_start: string | null; period_end: string | null; movement_count: number; reconciliation_status: string | null };

const banks: { id: Bank; label: string; monogram: string; tone: string }[] = [
  { id: "bancolombia", label: "Bancolombia", monogram: "B", tone: "bg-amber-50 text-amber-800" },
  { id: "nequi", label: "Nequi", monogram: "N", tone: "bg-pink-50 text-pink-700" },
  { id: "bbva", label: "BBVA", monogram: "BB", tone: "bg-blue-50 text-blue-700" },
];
const money = (value: number | null | undefined) => value == null ? "—" : new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
const fmtNumber = (value: number) => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 }).format(value);
const bankLabel = (id: Bank) => banks.find((bank) => bank.id === id)?.label ?? id;
const postingStatusLabel = (status?: string) => ({ pending_extraction_review: "validar extracto", pending_rule: "sin regla", ambiguous_rule: "regla ambigua", pending_approval: "requiere revisión", pending_bank_account: "falta configurar banco", pending_account: "falta cuenta PUC", pending_third_party: "falta tercero", pending_date: "falta fecha", pending_zero_amount: "valor cero", posted: "contabilizado" } as Record<string, string>)[status ?? ""] ?? status ?? "pendiente";

function getManualCandidates(
  movement: ReconciliationResult["unmatched_bank"][number],
  entries: ReconciliationResult["unmatched_ledger"],
) {
  const signed = movement.credit_amount - movement.debit_amount;
  const bankDate = movement.movement_date ? new Date(`${movement.movement_date}T00:00:00`).getTime() : NaN;
  const bankReference = (movement.document_reference ?? "").toLocaleLowerCase("es").replace(/[^a-z0-9]/g, "");
  return entries.filter((entry) => {
    if (Math.abs(entry.signed_amount - signed) > 0.01) return false;
    if (bankDate && Math.abs(bankDate - new Date(`${entry.entry_date}T00:00:00`).getTime()) > 3 * 86400000) return false;
    const ledgerReference = (entry.reference ?? "").toLocaleLowerCase("es").replace(/[^a-z0-9]/g, "");
    return !(bankReference && ledgerReference && bankReference !== ledgerReference);
  });
}

function downloadBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 500);
}

export default function Home() {
  const router = useRouter();
  const [bank, setBank] = useState<Bank>("bancolombia");
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<ExtractResult | null>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [ledgerFile, setLedgerFile] = useState<File | null>(null);
  const [ledgerAccount, setLedgerAccount] = useState("");
  const [ledgerOpening, setLedgerOpening] = useState("");
  const [ledgerClosing, setLedgerClosing] = useState("");
  const [accountingBusy, setAccountingBusy] = useState(false);
  const [accountingError, setAccountingError] = useState("");
  const [accountingNotice, setAccountingNotice] = useState("");
  const [reconciliation, setReconciliation] = useState<ReconciliationResult | null>(null);
  const [manualSelections, setManualSelections] = useState<Record<number, string>>({});
  const [history, setHistory] = useState<StatementListItem[]>([]);
  const [historyError, setHistoryError] = useState("");
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const pageSize = 15;
  const bankInfo = banks.find((item) => item.id === (result?.bank ?? bank)) ?? banks[0];

  const filtered = useMemo(() => {
    const rows = result?.transactions ?? [];
    const q = query.trim().toLocaleLowerCase("es");
    if (!q) return rows;
    return rows.filter((row) => Object.values(row).join(" ").toLocaleLowerCase("es").includes(q));
  }, [result, query]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const shown = filtered.slice((page - 1) * pageSize, page * pageSize);
  const summary = result?.summary ?? {};
  const verified = result?.verification?.status === "extraccion_completa";

  async function loadHistory() {
    try {
      const response = await fetch("/api/statements", { cache: "no-store" });
      if (!response.ok) throw new Error();
      const data = await response.json();
      setHistory(data.statements ?? []); setHistoryError("");
    } catch { setHistoryError("Historial PostgreSQL no disponible"); }
  }

  useEffect(() => {
    let active = true;
    fetch("/api/statements", { cache: "no-store" })
      .then(async (response) => { if (!response.ok) throw new Error(); return response.json(); })
      .then((data) => { if (active) { setHistory(data.statements ?? []); setHistoryError(""); } })
      .catch(() => { if (active) setHistoryError("Historial PostgreSQL no disponible"); });
    return () => { active = false; };
  }, []);

  async function openSavedStatement(id: string) {
    if (!id) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/statements/${id}`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? "No se pudo cargar el extracto.");
      setResult(data as ExtractResult); setBank(data.bank); setLedgerAccount(data.header?.account ?? "");
      setReconciliation(null); setManualSelections({}); setLedgerFile(null); setLedgerOpening(""); setLedgerClosing("");
      setQuery(""); setPage(1);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "No se pudo cargar el extracto."); }
    finally { setBusy(false); }
  }

  function selectFile(next: File | undefined) {
    if (!next) return;
    if (!next.name.toLowerCase().endsWith(".pdf")) { setError("Selecciona un archivo PDF."); return; }
    if (next.size > 25 * 1024 * 1024) { setError("El archivo supera el límite de 25 MB."); return; }
    setFile(next);
    setError("");
  }
  function onFileChange(event: ChangeEvent<HTMLInputElement>) { selectFile(event.target.files?.[0]); }
  function onDrop(event: DragEvent<HTMLDivElement>) { event.preventDefault(); selectFile(event.dataTransfer.files?.[0]); }

  async function processFile() {
    if (!file) { setError("Selecciona un extracto PDF para comenzar."); return; }
    setBusy(true); setError("");
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("bank", bank);
      const response = await fetch("/api/upload", { method: "POST", body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? "No se pudo leer el extracto.");
      setResult(data as ExtractResult);
      setLedgerAccount(data.header?.account ?? "");
      setLedgerFile(null); setLedgerOpening(""); setLedgerClosing(""); setReconciliation(null); setManualSelections({}); setAccountingError("");
      setQuery(""); setPage(1);
      void loadHistory();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo procesar el archivo.");
    } finally { setBusy(false); }
  }

  async function importAndReconcile() {
    if (!result?.persistence?.statement_id) { setAccountingError("El extracto no está guardado en PostgreSQL. Revisa la conexión y procésalo de nuevo."); return; }
    if (!ledgerFile) { setAccountingError("Selecciona el CSV con los movimientos de contabilidad."); return; }
    if (!ledgerAccount.trim()) { setAccountingError("Indica el número de la cuenta que se va a conciliar."); return; }
    if (!ledgerOpening.trim() || !ledgerClosing.trim()) { setAccountingError("Indica los saldos inicial y final contables para verificar la fórmula completa."); return; }
    setAccountingBusy(true); setAccountingError(""); setReconciliation(null);
    try {
      const form = new FormData();
      form.append("file", ledgerFile); form.append("account_number", ledgerAccount.trim());
      form.append("opening_balance", ledgerOpening); form.append("closing_balance", ledgerClosing);
      const periodYear = result.header.period_start?.match(/\b(20\d{2})\b/)?.[1] ?? result.header.period_end?.match(/\b(20\d{2})\b/)?.[1];
      if (periodYear) form.append("period_year", periodYear);
      const imported = await fetch("/api/ledger/import", { method: "POST", body: form });
      const importResult = await imported.json();
      if (!imported.ok) throw new Error(importResult.detail ?? "No se pudo importar la contabilidad.");
      const response = await fetch(`/api/statements/${result.persistence.statement_id}/reconcile?date_tolerance_days=3`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(`CSV importado (${importResult.row_count} registros), pero no se pudo conciliar: ${data.detail ?? "Error del servidor"}`);
      setReconciliation(data as ReconciliationResult);
    } catch (cause) {
      setAccountingError(cause instanceof Error ? cause.message : "No se pudo completar la conciliación.");
    } finally { setAccountingBusy(false); }
  }

  async function reconcileAll() {
    const statementId = result?.persistence?.statement_id;
    if (!statementId || !reconciliation) {
      setAccountingError("Primero importa el CSV contable para poder cruzar ambos registros.");
      return;
    }
    setAccountingBusy(true); setAccountingError(""); setAccountingNotice("");
    try {
      const response = await fetch(`/api/statements/${statementId}/reconcile?date_tolerance_days=3`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? "No se pudo ejecutar el cruce.");
      setReconciliation(data as ReconciliationResult);
      setAccountingNotice(data.status === "reconciled"
        ? "Conciliación completa: movimientos y saldos coinciden."
        : `Cruce actualizado: ${data.matches} coincidencias; revisa los pendientes y las diferencias.`);
    } catch (cause) {
      setAccountingError(cause instanceof Error ? cause.message : "No se pudo ejecutar el cruce.");
    } finally { setAccountingBusy(false); }
  }

  async function generatePendingEntries() {
    const statementId = result?.persistence?.statement_id;
    const eligible = reconciliation?.adjustment_proposals.filter((item) => item.status !== "posted" && item.status !== "rejected").length ?? 0;
    if (!statementId || !reconciliation || eligible === 0) return;
    if (!window.confirm(`Se intentarán generar hasta ${eligible} asientos para movimientos bancarios pendientes, usando las reglas PUC configuradas. ¿Continuar?`)) return;
    setAccountingBusy(true); setAccountingError(""); setAccountingNotice("");
    try {
      const response = await fetch(`/api/accounting/statements/${statementId}/post-pending`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? "No se pudieron generar los asientos.");
      setReconciliation(data.reconciliation as ReconciliationResult);
      const posting = data.posting as { generated: number; pending: number };
      setAccountingNotice(`${posting.generated} asientos generados${posting.pending ? ` · ${posting.pending} requieren completar regla, cuenta, tercero o datos` : ""}.`);
    } catch (cause) {
      setAccountingError(cause instanceof Error ? cause.message : "No se pudieron generar los asientos.");
    } finally { setAccountingBusy(false); }
  }

  async function matchManually(bankMovementId: number) {
    if (!reconciliation) return;
    const ledgerEntryId = Number(manualSelections[bankMovementId]);
    if (!ledgerEntryId) return;
    setAccountingBusy(true); setAccountingError("");
    try {
      const response = await fetch(`/api/reconciliations/${reconciliation.reconciliation_id}/match`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bank_movement_id: bankMovementId, ledger_entry_id: ledgerEntryId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? "No se pudo guardar el cruce manual.");
      setReconciliation(data as ReconciliationResult);
      setManualSelections((current) => { const next = { ...current }; delete next[bankMovementId]; return next; });
    } catch (cause) { setAccountingError(cause instanceof Error ? cause.message : "No se pudo guardar el cruce manual."); }
    finally { setAccountingBusy(false); }
  }

  async function postAdjustment(proposalId: number) {
    setAccountingBusy(true); setAccountingError("");
    try {
      const response = await fetch(`/api/accounting/proposals/${proposalId}/post`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? "No se pudo contabilizar el ajuste.");
      if (data.reconciliation) setReconciliation(data.reconciliation as ReconciliationResult);
      else if (data.posting?.status !== "posted") throw new Error(`Ajuste pendiente: ${data.posting?.status ?? "revisa reglas y terceros"}.`);
    } catch (cause) { setAccountingError(cause instanceof Error ? cause.message : "No se pudo contabilizar."); }
    finally { setAccountingBusy(false); }
  }

  function exportCsv() {
    if (!result) return;
    const headers = ["Fecha", "Descripción", "Sucursal", "Documento", "Débito", "Crédito", "Saldo"];
    // Keep the bank's cash-flow sign in exports: debits decrease the account.
    const rows = result.transactions.map((row) => [row.date, row.description, row.branch ?? "", row.document ?? "", row.debit ? -Math.abs(row.debit) : 0, row.credit ? Math.abs(row.credit) : 0, row.balance ?? ""]);
    const csv = [headers, ...rows].map((row) => row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(",")).join("\r\n");
    downloadBlob("fynconta-movimientos.csv", new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }));
  }

  async function exportExcel() {
    if (!result) return;
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "FynConta";
    const sheet = workbook.addWorksheet("Movimientos", { views: [{ state: "frozen", ySplit: 1 }] });
    sheet.columns = [
      { header: "Fecha", key: "date", width: 15 }, { header: "Descripción", key: "description", width: 48 },
      { header: "Sucursal", key: "branch", width: 24 }, { header: "Documento", key: "document", width: 18 },
      { header: "Débito", key: "debit", width: 18 }, { header: "Crédito", key: "credit", width: 18 }, { header: "Saldo", key: "balance", width: 18 },
    ];
    sheet.addRows(result.transactions.map((row) => ({
      ...row,
      debit: row.debit ? -Math.abs(row.debit) : 0,
      credit: row.credit ? Math.abs(row.credit) : 0,
    })));
    sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF176B50" } };
    ["debit", "credit", "balance"].forEach((key) => { const col = sheet.getColumn(key); col.numFmt = '"$" #,##0.00;[Red]-"$" #,##0.00;"—"'; });
    const buffer = await workbook.xlsx.writeBuffer();
    downloadBlob("fynconta-movimientos.xlsx", new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  }

  const title = result?.presentation.document_title ?? "Extractos";

  return (
    <div className="min-h-screen xl:flex">
      <aside className="sticky top-0 hidden h-screen w-[248px] shrink-0 flex-col border-r border-[#e6ebe7] bg-white px-5 py-6 xl:flex">
        <div className="flex items-center gap-3 px-1">
          <div className="grid size-10 place-items-center rounded-xl bg-[#176b50] text-sm font-extrabold text-white">F</div>
          <div><div className="text-[17px] font-extrabold tracking-[-.04em] text-[#17251f]">fynconta</div><div className="text-[10px] font-semibold uppercase tracking-[.16em] text-[#8b9690]">Finanzas claras</div></div>
        </div>
        <div className="mt-10 px-2 text-[10px] font-bold uppercase tracking-[.16em] text-[#98a29c]">Espacio de trabajo</div>
        <button className="mt-3 flex w-full items-center gap-3 rounded-xl bg-[#edf6f1] px-3.5 py-3 text-left text-[13px] font-semibold text-[#176b50]">
          <FileText size={17} strokeWidth={1.8} /> Extractos bancarios
        </button>
        <div className="mt-auto rounded-2xl border border-[#e8eee9] bg-[#f9fbf9] p-4">
          <div className="flex items-center gap-2 text-[12px] font-semibold"><ShieldCheck size={16} className="text-[#176b50]" /> Procesamiento privado</div>
          <p className="mt-2 text-[11px] leading-5 text-[#7d8982]">Se guardan los datos extraídos y los cruces para continuar la conciliación.</p>
        </div>
        <div className="mt-5 border-t border-[#edf0ee] pt-4 text-[11px] text-[#9aa39e]">FynConta · Workspace local</div>
      </aside>

      <main className="min-w-0 w-full flex-1 px-3 pb-8 pt-4 sm:px-5 lg:px-7 xl:px-8 2xl:px-10">
        <header className="mb-6 flex min-h-11 items-center justify-between gap-3">
          <div className="flex items-center gap-3 xl:hidden">
            <div className="grid size-9 place-items-center rounded-xl bg-[#176b50] text-sm font-extrabold text-white">F</div>
            <span className="text-sm font-extrabold tracking-tight">fynconta</span>
          </div>
          <div className="hidden text-[11px] font-medium text-[#8b9690] xl:block">Área de trabajo <span className="mx-2 text-[#c4cbc6]">/</span> Extractos</div>
          <div className="ml-auto flex items-center gap-2.5">
            <Link href="/accounting" className="rounded-lg border border-[#e3e9e4] bg-white px-3 py-2 text-[11px] font-semibold text-[#526158] hover:bg-[#f7faf8]">Contabilizador</Link>
            <div className="hidden items-center gap-2 rounded-full border border-[#e3e9e4] bg-white px-3 py-2 text-[11px] font-semibold text-[#68756d] sm:flex"><span className="size-1.5 rounded-full bg-[#36a275]" /> Procesamiento local</div>
            <button onClick={async () => { await fetch("/api/auth/logout", { method: "POST" }); router.push("/login"); }} className="rounded-lg border border-[#e3e9e4] bg-white px-3 py-2 text-[11px] font-semibold text-[#526158] hover:bg-[#f7faf8]">Cerrar sesión</button>
          </div>
        </header>

        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="mb-1.5 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[.16em] text-[#176b50]"><Sparkles size={13} /> Centro financiero</div>
            <h1 className="text-[26px] font-bold leading-tight tracking-[-.045em] text-[#17251f] sm:text-[32px]">{title}</h1>
            <p className="mt-1 text-[12px] text-[#7c8881]">{result ? `${bankLabel(result.bank)} · ${result.filename}` : "Tus extractos, listos para revisar."}</p>
          </div>
          {result && <div className={`flex items-center gap-2 rounded-full border px-3 py-2 text-[11px] font-semibold ${verified ? "border-[#d8eee3] bg-[#f0faf5] text-[#17724e]" : "border-amber-200 bg-amber-50 text-amber-800"}`}>
            {verified ? <Check size={14} /> : <CircleAlert size={14} />} {verified ? "Extracción completa" : "Revisar extracción"}
          </div>}
        </div>

        {(history.length > 0 || historyError) && <section className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e7ece8] bg-white px-3.5 py-2.5">
          <div><div className="text-[10px] font-bold text-[#34443b]">Extractos guardados</div><div className="mt-0.5 text-[9px] text-[#929c95]">{historyError || `${history.length} extracto${history.length === 1 ? "" : "s"} en PostgreSQL`}</div></div>
          {history.length > 0 && <select defaultValue="" onChange={(e) => void openSavedStatement(e.target.value)} className="h-9 min-w-56 max-w-full rounded-lg border border-[#e5eae6] bg-white px-3 text-[10px] text-[#34443b]"><option value="">Abrir un extracto anterior…</option>{history.map((item) => <option key={item.id} value={item.id}>{bankLabel(item.bank)} · {item.customer_name || "Sin titular"} · {item.period_start ?? "Sin período"} · {item.movement_count} movimientos</option>)}</select>}
        </section>}

        <section className="mb-4 grid gap-3 rounded-2xl border border-[#e7ece8] bg-white p-3 shadow-[0_1px_2px_rgba(20,40,30,.025)] md:grid-cols-[220px_minmax(0,1fr)_190px] md:items-center md:p-4">
          <label className="relative block">
            <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[.12em] text-[#859089]">Banco</span>
            <select value={bank} onChange={(e) => setBank(e.target.value as Bank)} className="h-10 w-full appearance-none rounded-xl border border-[#e6ebe7] bg-[#fbfcfb] pl-3 pr-9 text-[12px] font-semibold text-[#24332b] outline-none transition focus:border-[#7ab49a] focus:ring-3 focus:ring-[#176b50]/10">
              {banks.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select><ChevronDown size={15} className="pointer-events-none absolute bottom-3 right-3 text-[#849088]" />
          </label>
          <div onDragOver={(e) => e.preventDefault()} onDrop={onDrop} onClick={() => inputRef.current?.click()} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") inputRef.current?.click(); }} className="flex min-h-14 cursor-pointer items-center gap-3 rounded-xl border border-dashed border-[#d5e1d9] bg-[#f9fcfa] px-3.5 py-2.5 transition hover:border-[#7ab49a] hover:bg-[#f3faf6]">
            <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-white text-[#176b50] shadow-sm"><ArrowDownToLine size={17} /></div>
            <div className="min-w-0 flex-1"><div className="truncate text-[12px] font-semibold text-[#34443b]">{file?.name ?? "Suelta tu extracto PDF aquí"}</div><div className="mt-0.5 text-[10px] text-[#919b95]">{file ? `${(file.size / 1024 / 1024).toFixed(2)} MB · Cambiar archivo` : "PDF de hasta 25 MB · o explora tu equipo"}</div></div>
            {file && <button onClick={(e) => { e.stopPropagation(); setFile(null); if (inputRef.current) inputRef.current.value = ""; }} className="grid size-7 place-items-center rounded-lg text-[#929c96] hover:bg-white hover:text-[#425149]" aria-label="Quitar archivo"><X size={15} /></button>}
            <input ref={inputRef} type="file" accept="application/pdf,.pdf" className="hidden" onChange={onFileChange} />
          </div>
          <button onClick={processFile} disabled={busy || !file} className="flex h-10 items-center justify-center gap-2 rounded-xl bg-[#176b50] px-4 text-[12px] font-bold text-white shadow-sm transition hover:bg-[#12583f] disabled:cursor-not-allowed disabled:opacity-45">
            {busy ? <LoaderCircle size={15} className="animate-spin" /> : <Sparkles size={15} />} {busy ? "Procesando…" : "Procesar extracto"} {!busy && <ArrowRight size={15} />}
          </button>
          {error && <div className="md:col-span-3 flex items-center gap-2 rounded-lg bg-[#fff3f1] px-3 py-2 text-[11px] font-medium text-[#b54137]"><CircleAlert size={14} /> {error}</div>}
        </section>

        {result && <>
          <section className="mb-4 grid gap-3 md:grid-cols-2">
            {result.presentation.header_panels.map((panel, index) => <article key={`${panel.title}-${index}`} className="overflow-hidden rounded-2xl border border-[#e5e9e6] bg-white shadow-[0_1px_2px_rgba(20,40,30,.02)]">
              <div className="flex items-center gap-2.5 border-b border-[#e9edeb] bg-[#fcfdfc] px-4 py-3"><span className="grid size-7 place-items-center rounded-lg bg-[#edf6f1] text-[#176b50]">{index === 0 ? <Building2 size={15} /> : <Wallet size={15} />}</span><h2 className="text-[12px] font-bold text-[#34443b]">{panel.title}</h2></div>
              <div className="px-4 py-1">{panel.rows.filter((row) => row.value).map((row, rowIndex) => <div key={`${row.label}-${rowIndex}`} className="grid grid-cols-[minmax(100px,.8fr)_minmax(0,1.2fr)] items-start gap-3 border-b border-[#f0f2f1] py-2 last:border-0"><span className="text-[10px] font-semibold text-[#758179]">{row.label}</span><span className="min-w-0 break-words text-right text-[11px] font-semibold text-[#25352c]" title={row.value}>{row.value}</span></div>)}</div>
            </article>)}
          </section>

          <section className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
            {[
              { label: "Saldo inicial", value: summary["saldo anterior"], Icon: Wallet, tone: "text-[#55776a] bg-[#edf5f0]" },
              { label: "Total ingresos", value: summary["total abonos"], Icon: ArrowDownToLine, tone: "text-[#168457] bg-[#eaf7f0]" },
              { label: "Total egresos", value: summary["total cargos"], Icon: ArrowUpRight, tone: "text-[#b76259] bg-[#fbefed]" },
              { label: "Saldo final", value: summary["saldo actual"], Icon: Landmark, tone: "text-[#496b9b] bg-[#edf2f9]" },
            ].map(({ label, value, Icon, tone }) => <article key={label} className="min-w-0 rounded-2xl border border-[#e5eae6] bg-white p-3.5 shadow-[0_1px_2px_rgba(20,40,30,.02)] sm:p-4">
              <div className="flex items-center justify-between gap-2"><span className="text-[10px] font-semibold text-[#7c8881] sm:text-[11px]">{label}</span><span className={`grid size-7 shrink-0 place-items-center rounded-lg ${tone}`}><Icon size={14} /></span></div>
              <div className="mt-2 truncate text-[17px] font-bold tracking-[-.035em] text-[#17251f] sm:text-xl">{money(value)}</div>
            </article>)}
          </section>

          <section className="mb-4 overflow-hidden rounded-2xl border border-[#e5eae6] bg-white shadow-[0_1px_2px_rgba(20,40,30,.025)]">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e9edeb] bg-[#fcfdfc] px-4 py-3">
              <div><h2 className="text-[12px] font-bold text-[#34443b]">Conciliación contable</h2><p className="mt-1 text-[10px] text-[#7c8881]">Cruza este extracto con los registros internos de la misma cuenta.</p></div>
              {result.persistence?.status === "saved" ? <span className="rounded-full bg-[#edf6f1] px-2.5 py-1 text-[9px] font-bold text-[#176b50]">Guardado en PostgreSQL · #{result.persistence.statement_id}</span> : <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[9px] font-bold text-amber-800">Extracto no persistido</span>}
            </div>
            {result.persistence?.status !== "saved" && <div className="mx-4 mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[10px] leading-5 text-amber-900">
              <b>No se puede conciliar todavía.</b> {result.persistence?.reason ?? "El PDF no quedó guardado."} Abre <a className="font-bold underline" href="https://fynconta-dashboard.onrender.com">FynConta en Render</a> y procesa el extracto allí; esta pestaña local necesita que PostgreSQL remoto acepte la conexión.
            </div>}
            <div className="grid gap-3 p-4 md:grid-cols-2 xl:grid-cols-[1.3fr_1fr_1fr_1fr_auto] xl:items-end">
              <label className="block"><span className="mb-1.5 block text-[9px] font-bold uppercase tracking-wide text-[#859089]">Archivo contable CSV</span><input type="file" accept=".csv,text/csv" onChange={(e) => setLedgerFile(e.target.files?.[0] ?? null)} className="block h-10 w-full rounded-lg border border-[#e5eae6] bg-white px-2 py-2 text-[10px] text-[#68756d] file:mr-2 file:rounded-md file:border-0 file:bg-[#edf6f1] file:px-2 file:py-1 file:text-[9px] file:font-semibold file:text-[#176b50]" /><span className="mt-1 block truncate text-[9px] text-[#929c95]">{ledgerFile?.name ?? "Fecha · Descripción · Valor firmado o Débito/Crédito"}</span></label>
              <label className="block"><span className="mb-1.5 block text-[9px] font-bold uppercase tracking-wide text-[#859089]">Número de cuenta</span><input value={ledgerAccount} onChange={(e) => setLedgerAccount(e.target.value)} placeholder="Cuenta del extracto" className="h-10 w-full rounded-lg border border-[#e5eae6] px-3 text-[11px] outline-none focus:border-[#7ab49a]" /></label>
              <label className="block"><span className="mb-1.5 block text-[9px] font-bold uppercase tracking-wide text-[#859089]">Saldo inicial contable</span><input value={ledgerOpening} onChange={(e) => setLedgerOpening(e.target.value)} placeholder="0,00" inputMode="decimal" className="h-10 w-full rounded-lg border border-[#e5eae6] px-3 text-[11px] outline-none focus:border-[#7ab49a]" /></label>
              <label className="block"><span className="mb-1.5 block text-[9px] font-bold uppercase tracking-wide text-[#859089]">Saldo final contable</span><input value={ledgerClosing} onChange={(e) => setLedgerClosing(e.target.value)} placeholder="0,00" inputMode="decimal" className="h-10 w-full rounded-lg border border-[#e5eae6] px-3 text-[11px] outline-none focus:border-[#7ab49a]" /></label>
              <button onClick={() => void importAndReconcile()} disabled={accountingBusy || !ledgerFile || result.persistence?.status !== "saved"} className="flex h-10 items-center justify-center gap-2 rounded-lg bg-[#176b50] px-3.5 text-[10px] font-bold text-white transition hover:bg-[#12583f] disabled:cursor-not-allowed disabled:opacity-45">{accountingBusy ? <LoaderCircle size={13} className="animate-spin" /> : <ArrowRight size={13} />}{accountingBusy ? "Conciliando…" : "Importar y conciliar"}</button>
              {accountingError && <div className="md:col-span-2 xl:col-span-5 rounded-lg bg-[#fff3f1] px-3 py-2 text-[10px] font-medium text-[#b54137]">{accountingError}</div>}
              {accountingNotice && <div className="md:col-span-2 xl:col-span-5 rounded-lg border border-[#dcebe2] bg-[#f3faf6] px-3 py-2 text-[10px] font-medium text-[#176b50]">{accountingNotice}</div>}
            </div>
            {reconciliation && <div className="border-t border-[#edf0ee] p-4">
              <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-[10px]">
                <span className={`rounded-full px-2.5 py-1 font-bold ${reconciliation.status === "reconciled" ? "bg-[#edf6f1] text-[#176b50]" : "bg-amber-50 text-amber-800"}`}>{reconciliation.status === "reconciled" ? "Conciliado" : reconciliation.status === "in_progress" ? "En revisión" : "Con diferencias"}</span>
                <span><b className="text-[#25352c]">{reconciliation.matches}</b> coincidencias</span>
                <span><b className="text-[#25352c]">{reconciliation.unmatched_bank_count}</b> pendientes del banco</span>
                <span><b className="text-[#25352c]">{reconciliation.unmatched_ledger_count}</b> pendientes contables</span>
                <span>Diferencia de saldos: <b className={reconciliation.difference != null && Math.abs(reconciliation.difference) < 0.02 ? "text-[#176b50]" : "text-[#a45a53]"}>{money(reconciliation.difference)}</b></span>
              </div>
              <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-[#e9edeb] bg-white p-3">
                <button onClick={() => void reconcileAll()} disabled={accountingBusy} className="flex h-9 items-center gap-2 rounded-lg bg-[#176b50] px-3.5 text-[10px] font-bold text-white hover:bg-[#12583f] disabled:opacity-50"><ArrowRight size={13}/>{accountingBusy ? "Procesando…" : "Conciliar todo"}</button>
                <button onClick={() => void generatePendingEntries()} disabled={accountingBusy || reconciliation.adjustment_proposals.every((item) => item.status === "posted" || item.status === "rejected")} className="flex h-9 items-center gap-2 rounded-lg border border-[#d9e7de] bg-[#f7fbf8] px-3.5 text-[10px] font-bold text-[#176b50] hover:bg-[#edf6f1] disabled:cursor-not-allowed disabled:opacity-45"><FileSpreadsheet size={13}/>{accountingBusy ? "Generando…" : "Generar asientos"}</button>
                <span className="text-[9px] text-[#849088]">Los asientos se proponen para diferencias del banco; cada uno respeta tus reglas PUC.</span>
              </div>
              <div className="mb-3 grid gap-2 rounded-xl border border-[#e9edeb] bg-[#fafcfa] p-3 text-[10px] sm:grid-cols-2">
                <div><div className="font-bold text-[#34443b]">Banco</div><div className="mt-1 text-[#68756d]">{money(reconciliation.bank_opening_balance)} + {money(reconciliation.bank_movement_total)} = {money(reconciliation.bank_calculated_closing_balance)} · extracto: {money(reconciliation.bank_closing_balance)}</div><div className={reconciliation.balance_checks.bank_rollforward_matches ? "mt-1 text-[#176b50]" : "mt-1 text-[#a45a53]"}>Diferencia de fórmula: {money(reconciliation.bank_rollforward_difference)}</div></div>
                <div><div className="font-bold text-[#34443b]">Contabilidad</div><div className="mt-1 text-[#68756d]">{money(reconciliation.book_opening_balance)} + {money(reconciliation.book_movement_total)} = {money(reconciliation.book_calculated_closing_balance)} · declarado: {money(reconciliation.book_closing_balance)}</div><div className={reconciliation.balance_checks.book_rollforward_matches && reconciliation.balance_checks.opening_balances_match ? "mt-1 text-[#176b50]" : "mt-1 text-[#a45a53]"}>Diferencia de fórmula: {money(reconciliation.book_rollforward_difference)} · saldo inicial vs banco: {money(reconciliation.opening_balance_difference)}</div></div>
              </div>
              {reconciliation.matched_pairs.length > 0 && <details className="mb-3 rounded-xl border border-[#dcebe2] bg-[#f7fbf8] p-3"><summary className="cursor-pointer text-[10px] font-bold text-[#176b50]">Movimientos conciliados · {reconciliation.matched_pairs.length} cruces banco ↔ contabilidad</summary><div className="mt-2 max-h-80 overflow-auto rounded-lg border border-[#e9edeb] bg-white"><table className="w-full min-w-[720px] text-left text-[9px]"><thead className="sticky top-0 bg-[#f8faf8] text-[#87938b]"><tr><th className="px-2 py-2">Fecha banco</th><th className="px-2 py-2">Movimiento del banco</th><th className="px-2 py-2 text-right">Valor banco</th><th className="px-2 py-2">Fecha contable</th><th className="px-2 py-2">Registro contable</th><th className="px-2 py-2">Cruce</th></tr></thead><tbody className="divide-y divide-[#f0f2f1]">{reconciliation.matched_pairs.map((pair) => <tr key={pair.bank_movement_id}><td className="whitespace-nowrap px-2 py-2">{pair.bank_date ?? "—"}</td><td className="max-w-56 truncate px-2 py-2" title={pair.bank_description}>{pair.bank_description}</td><td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{money(pair.credit_amount - pair.debit_amount)}</td><td className="whitespace-nowrap px-2 py-2">{pair.book_date}</td><td className="max-w-56 truncate px-2 py-2" title={pair.book_description}>{pair.book_description}</td><td className="px-2 py-2">{pair.match_method === "automatic" ? "Automático" : "Manual"}</td></tr>)}</tbody></table></div></details>}
              {reconciliation.unmatched_bank.length > 0 && <div className="mb-3 rounded-xl border border-[#e9edeb] p-3"><h3 className="mb-2 text-[10px] font-bold text-[#34443b]">Pendientes del banco · cruce manual</h3><div className="space-y-2">{reconciliation.unmatched_bank.map((movement) => {
                const signed = movement.credit_amount - movement.debit_amount;
                const candidates = getManualCandidates(movement, reconciliation.unmatched_ledger);
                return <div key={movement.id} className="grid gap-2 rounded-lg bg-[#fafcfa] p-2 sm:grid-cols-[minmax(0,1fr)_minmax(180px,1.2fr)_auto] sm:items-center"><div className="min-w-0"><div className="truncate text-[10px] font-semibold text-[#46554c]">{movement.raw_date} · {movement.description}</div><div className="mt-0.5 text-[9px] tabular-nums text-[#a45a53]">Banco: {money(signed)}</div></div><select value={manualSelections[movement.id] ?? ""} onChange={(e) => setManualSelections((current) => ({ ...current, [movement.id]: e.target.value }))} disabled={!candidates.length || accountingBusy} className="h-9 min-w-0 rounded-md border border-[#e3e9e4] bg-white px-2 text-[9px] text-[#46554c]"><option value="">{candidates.length ? "Elegir registro contable del mismo valor…" : "Sin candidato contable por valor"}</option>{candidates.map((entry) => <option key={entry.id} value={entry.id}>{entry.entry_date} · {entry.description} · {money(entry.signed_amount)}</option>)}</select><button onClick={() => void matchManually(movement.id)} disabled={accountingBusy || !manualSelections[movement.id]} className="h-9 rounded-md border border-[#d9e7de] px-3 text-[9px] font-semibold text-[#176b50] hover:bg-[#edf6f1] disabled:opacity-40">Conciliar</button></div>;
              })}</div></div>}
              {(reconciliation.adjustment_proposals.length > 0 || reconciliation.unmatched_ledger.length > 0) && <div className="grid gap-3 lg:grid-cols-2">
                {reconciliation.adjustment_proposals.length > 0 && <div className="rounded-xl border border-[#e9edeb] p-3"><h3 className="mb-2 text-[10px] font-bold text-[#34443b]">Ajustes bancarios · propuesta contable</h3><div className="max-h-80 space-y-1.5 overflow-auto">{reconciliation.adjustment_proposals.map((item) => <div key={item.id} className="flex items-center justify-between gap-3 border-b border-[#f0f2f1] py-1.5 text-[10px] last:border-0"><span className="min-w-0 truncate text-[#68756d]">{item.description}<span className="ml-1 text-[9px] text-[#929c95]">{item.accounting_document_number ?? postingStatusLabel(item.posting_status ?? item.status)}</span></span><span className="flex shrink-0 items-center gap-2"><b className="font-semibold tabular-nums text-[#a45a53]">{money(item.amount)}</b>{item.status !== "posted" && <button disabled={accountingBusy} onClick={() => void postAdjustment(item.id)} className="rounded-md border border-[#d9e7de] px-2 py-1 text-[9px] font-bold text-[#176b50] hover:bg-[#edf6f1] disabled:opacity-40">Contabilizar</button>}</span></div>)}</div><Link href="/accounting" className="mt-2 inline-block text-[9px] font-semibold text-[#176b50] hover:underline">Configurar PUC y reglas →</Link></div>}
                {reconciliation.unmatched_ledger.length > 0 && <div className="rounded-xl border border-[#e9edeb] p-3"><h3 className="mb-2 text-[10px] font-bold text-[#34443b]">Movimientos contables pendientes · {reconciliation.unmatched_ledger.length}</h3><div className="max-h-80 space-y-1.5 overflow-auto">{reconciliation.unmatched_ledger.map((item) => <div key={item.id} className="flex justify-between gap-3 text-[10px]"><span className="truncate text-[#68756d]">{item.entry_date} · {item.description}</span><span className="shrink-0 font-semibold tabular-nums">{money(item.signed_amount)}</span></div>)}</div></div>}
              </div>}
            </div>}
          </section>

          <section className="mb-4 overflow-hidden rounded-2xl border border-[#e5eae6] bg-white shadow-[0_1px_2px_rgba(20,40,30,.025)]">
            <div className="flex items-center gap-2 border-b border-[#e9edeb] bg-[#fcfdfc] px-4 py-3"><div className="grid size-7 place-items-center rounded-lg bg-[#edf6f1] text-[#176b50]"><FileSpreadsheet size={15} /></div><h2 className="text-[12px] font-bold text-[#34443b]">{result.presentation.summary_title}</h2><span className="ml-auto rounded-full bg-[#f0f3f1] px-2.5 py-1 text-[9px] font-bold text-[#7b8780]">{result.presentation.summary_rows.length} conceptos</span></div>
            <div className="grid gap-x-5 px-3 sm:grid-cols-2 sm:px-4">{result.presentation.summary_rows.map((row, index) => <div key={`${row.label}-${index}`} className="grid min-w-0 grid-cols-[minmax(0,1fr)_38px_minmax(90px,auto)] items-center gap-2 border-b border-[#f0f2f1] py-2.5 last:border-0 sm:[&:nth-last-child(-n+2)]:border-0">
              <span className="truncate text-[10px] font-semibold text-[#59675f] sm:text-[11px]" title={row.label}>{row.label}</span><span className="text-right text-[10px] tabular-nums text-[#86918b]">{row.count}</span><span className="text-right text-[11px] font-semibold tabular-nums text-[#26372e] sm:text-[12px]">{row.value}</span>
            </div>)}</div>
          </section>
        </>}

        <section className="overflow-hidden rounded-2xl border border-[#e5eae6] bg-white shadow-[0_1px_2px_rgba(20,40,30,.025)]">
          <div className="flex flex-col gap-3 border-b border-[#e9edeb] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2.5"><div className={`grid size-8 place-items-center rounded-lg text-[10px] font-extrabold ${bankInfo.tone}`}>{bankInfo.monogram}</div><div><h2 className="text-[13px] font-bold text-[#26372e]">Movimientos</h2><p className="mt-0.5 text-[10px] text-[#89948d]">{result ? `${fmtNumber(result.count)} registros · ${result.pages} páginas` : "Cargue un extracto para ver los registros"}</p></div></div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="relative min-w-0 flex-1 sm:w-52 sm:flex-none"><Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#97a19b]" /><input value={query} onChange={(e) => { setQuery(e.target.value); setPage(1); }} placeholder="Buscar movimiento" className="h-9 w-full rounded-lg border border-[#e5eae6] bg-white pl-9 pr-3 text-[11px] outline-none placeholder:text-[#a5aea8] focus:border-[#8ebca3]" /></label>
              <button onClick={exportCsv} disabled={!result} className="flex h-9 items-center gap-1.5 rounded-lg border border-[#e2e8e3] px-3 text-[10px] font-semibold text-[#506056] transition hover:bg-[#f7faf8] disabled:opacity-40"><ArrowDownToLine size={13} /> CSV</button>
              <button onClick={() => void exportExcel()} disabled={!result} className="flex h-9 items-center gap-1.5 rounded-lg border border-[#e2e8e3] px-3 text-[10px] font-semibold text-[#506056] transition hover:bg-[#f7faf8] disabled:opacity-40"><FileSpreadsheet size={13} /> Excel</button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[850px] border-collapse text-left">
              <thead><tr className="bg-[#f8faf8] text-[9px] font-bold uppercase tracking-[.12em] text-[#8a968e]"><th className="px-4 py-3">Fecha</th><th className="px-4 py-3">Descripción</th><th className="px-3 py-3">Sucursal</th><th className="px-3 py-3">Documento</th><th className="px-3 py-3 text-right">Débito</th><th className="px-3 py-3 text-right">Crédito</th><th className="px-4 py-3 text-right">Saldo</th></tr></thead>
              <tbody className="divide-y divide-[#f0f2f1]">
                {shown.map((row, index) => <tr key={`${row.date}-${row.description}-${index}`} className="transition hover:bg-[#f8fbf9] even:bg-[#fcfdfc]"><td className="whitespace-nowrap px-4 py-3 text-[10px] font-medium tabular-nums text-[#69766e]">{row.date}</td><td className="max-w-[380px] truncate px-4 py-3 text-[10px] font-semibold text-[#34443b]" title={row.description}>{row.description}</td><td className="max-w-36 truncate px-3 py-3 text-[10px] text-[#76827a]">{row.branch || "—"}</td><td className="px-3 py-3 text-[10px] tabular-nums text-[#76827a]">{row.document || "—"}</td><td className="whitespace-nowrap px-3 py-3 text-right text-[10px] font-medium tabular-nums text-[#a45a53]">{row.debit ? money(row.debit) : "—"}</td><td className="whitespace-nowrap px-3 py-3 text-right text-[10px] font-semibold tabular-nums text-[#168457]">{row.credit ? money(row.credit) : "—"}</td><td className="whitespace-nowrap px-4 py-3 text-right text-[10px] font-semibold tabular-nums text-[#293a31]">{money(row.balance)}</td></tr>)}
              </tbody>
            </table>
            {!result && <div className="flex min-h-48 flex-col items-center justify-center px-4 text-center"><div className="grid size-10 place-items-center rounded-full bg-[#f3f7f4] text-[#789286]"><FileText size={18} /></div><p className="mt-3 text-[12px] font-semibold text-[#46554c]">Sin movimientos por ahora</p><p className="mt-1 text-[10px] text-[#929c95]">Selecciona el banco y carga el PDF.</p></div>}
            {result && shown.length === 0 && <div className="py-12 text-center text-[11px] text-[#88938c]">No hay movimientos que coincidan con la búsqueda.</div>}
          </div>
          {result && <div className="flex items-center justify-between border-t border-[#edf0ee] px-4 py-3"><span className="text-[10px] text-[#89948d]">{filtered.length ? `Mostrando ${((page - 1) * pageSize) + 1}–${Math.min(page * pageSize, filtered.length)} de ${fmtNumber(filtered.length)}` : "0 resultados"}</span><div className="flex items-center gap-2"><button onClick={() => setPage(Math.max(1, page - 1))} disabled={page <= 1} aria-label="Página anterior" className="grid size-8 place-items-center rounded-lg border border-[#e5eae6] text-[#627068] hover:bg-[#f8faf8] disabled:opacity-35"><ArrowLeft size={14} /></button><span className="min-w-12 text-center text-[10px] font-semibold tabular-nums text-[#637067]">{page} / {pages}</span><button onClick={() => setPage(Math.min(pages, page + 1))} disabled={page >= pages} aria-label="Página siguiente" className="grid size-8 place-items-center rounded-lg border border-[#e5eae6] text-[#627068] hover:bg-[#f8faf8] disabled:opacity-35"><ArrowRight size={14} /></button></div></div>}
        </section>
        <footer className="mt-3 flex flex-wrap items-center justify-between gap-2 px-1 text-[9px] text-[#9aa39d]"><span>FynConta · Panel de extractos</span><span className="inline-flex items-center gap-1.5"><ShieldCheck size={12} /> Extractos y conciliaciones en PostgreSQL</span></footer>
      </main>
    </div>
  );
}

