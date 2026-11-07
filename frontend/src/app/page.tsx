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
type StatementWorkflow = { status?: string; movements_reconciled?: number; difference?: number | null; posting?: { generated: number; pending: number; processed?: number; details?: unknown[] } };
type StatementListItem = { id: number; bank: Bank; source_filename: string; customer_name: string | null; period_start: string | null; period_end: string | null; movement_count: number; reconciliation_status: string | null };

const banks: { id: Bank; label: string; monogram: string; tone: string }[] = [
  { id: "bancolombia", label: "Bancolombia", monogram: "B", tone: "bg-amber-50 text-amber-800" },
  { id: "nequi", label: "Nequi", monogram: "N", tone: "bg-pink-50 text-pink-700" },
  { id: "bbva", label: "BBVA", monogram: "BB", tone: "bg-blue-50 text-blue-700" },
];
const money = (value: number | null | undefined) => value == null ? "—" : new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
const fmtNumber = (value: number) => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 }).format(value);
const bankLabel = (id: Bank) => banks.find((bank) => bank.id === id)?.label ?? id;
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
  const [accountingBusy, setAccountingBusy] = useState(false);
  const [accountingError, setAccountingError] = useState("");
  const [accountingNotice, setAccountingNotice] = useState("");
  const [workflow, setWorkflow] = useState<StatementWorkflow | null>(null);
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
      setResult(data as ExtractResult); setBank(data.bank); setWorkflow(null); setAccountingError(""); setAccountingNotice("");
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
      setWorkflow(null); setAccountingError(""); setAccountingNotice("");
      setQuery(""); setPage(1);
      void loadHistory();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo procesar el archivo.");
    } finally { setBusy(false); }
  }

  async function reconcileAll() {
    const statementId = result?.persistence?.statement_id;
    if (!statementId) {
      setAccountingError("El extracto debe quedar guardado antes de conciliarlo. Revisa la conexión con PostgreSQL.");
      return;
    }
    setAccountingBusy(true); setAccountingError(""); setAccountingNotice("");
    try {
      const response = await fetch(`/api/statements/${statementId}/reconcile-all`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? "No se pudo conciliar el extracto.");
      setWorkflow((current) => ({ ...current, ...data }));
      setAccountingNotice(data.status === "reconciled"
        ? `${data.movements_reconciled} movimientos verificados · saldo calculado ${money(data.calculated_closing_balance)} coincide con el extracto.`
        : `Se verificaron ${data.movements_reconciled} movimientos, pero la fórmula no cuadra. Diferencia: ${money(data.difference)}; saldo calculado: ${money(data.calculated_closing_balance)} · saldo del extracto: ${money(data.closing_balance)}.`);
    } catch (cause) {
      setAccountingError(cause instanceof Error ? cause.message : "No se pudo ejecutar el cruce.");
    } finally { setAccountingBusy(false); }
  }

  async function generatePendingEntries() {
    const statementId = result?.persistence?.statement_id;
    if (!statementId) { setAccountingError("El extracto debe quedar guardado antes de generar asientos."); return; }
    if (!window.confirm(`Se procesarán los ${result?.count ?? 0} movimientos del extracto con las reglas PUC y terceros configurados. ¿Continuar?`)) return;
    setAccountingBusy(true); setAccountingError(""); setAccountingNotice("");
    try {
      const response = await fetch(`/api/accounting/statements/${statementId}/post-pending`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? "No se pudieron generar los asientos.");
      const posting = data.posting as { generated: number; pending: number };
      setWorkflow((current) => ({ ...current, posting }));
      setAccountingNotice(`${posting.generated} asientos generados${posting.pending ? ` · ${posting.pending} requieren completar regla, cuenta, tercero o datos` : ""}.`);
    } catch (cause) {
      setAccountingError(cause instanceof Error ? cause.message : "No se pudieron generar los asientos.");
    } finally { setAccountingBusy(false); }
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
              <div><h2 className="text-[12px] font-bold text-[#34443b]">Conciliación del extracto</h2><p className="mt-1 text-[10px] text-[#7c8881]">Valida el saldo del banco y genera comprobantes para sus movimientos.</p></div>
              {result.persistence?.status === "saved" ? <span className="rounded-full bg-[#edf6f1] px-2.5 py-1 text-[9px] font-bold text-[#176b50]">Extracto guardado · #{result.persistence.statement_id}</span> : <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[9px] font-bold text-amber-800">Guarda el extracto para habilitar acciones</span>}
            </div>
            <div className="flex flex-wrap items-center gap-2 p-4">
              <button onClick={() => void reconcileAll()} disabled={accountingBusy || result.persistence?.status !== "saved"} className="flex h-10 items-center gap-2 rounded-lg bg-[#176b50] px-4 text-[10px] font-bold text-white hover:bg-[#12583f] disabled:cursor-not-allowed disabled:opacity-45"><Check size={14}/>{accountingBusy ? "Procesando…" : workflow?.status === "reconciled" ? "Conciliado" : "Conciliar todo"}</button>
              <button onClick={() => void generatePendingEntries()} disabled={accountingBusy || result.persistence?.status !== "saved"} className="flex h-10 items-center gap-2 rounded-lg border border-[#d9e7de] bg-[#f7fbf8] px-4 text-[10px] font-bold text-[#176b50] hover:bg-[#edf6f1] disabled:cursor-not-allowed disabled:opacity-45"><FileSpreadsheet size={14}/>{accountingBusy ? "Generando…" : "Generar asientos"}</button>
              <Link href="/accounting" className="ml-auto text-[10px] font-semibold text-[#176b50] hover:underline">Configurar reglas PUC y terceros →</Link>
              {accountingError && <div className="w-full rounded-lg bg-[#fff3f1] px-3 py-2 text-[10px] font-medium text-[#b54137]">{accountingError}</div>}
              {accountingNotice && <div className="w-full rounded-lg border border-[#dcebe2] bg-[#f3faf6] px-3 py-2 text-[10px] font-medium text-[#176b50]">{accountingNotice}</div>}
            </div>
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

