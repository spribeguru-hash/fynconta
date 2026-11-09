"use client";

import { useRouter } from "next/navigation";
import {
  ArrowDownToLine, ArrowRight, ArrowUpRight, Building2, Check, ChevronDown, CircleAlert,
  FileSpreadsheet, FileText, Landmark, LoaderCircle, ShieldCheck, Sparkles, Wallet, X,
} from "lucide-react";
import { ChangeEvent, DragEvent, useEffect, useRef, useState } from "react";
import type { Bank, ExtractResult } from "@/lib/statement-types";
import { StatementWorkflow } from "./statement-workflow";
type StatementListItem = { id: number; bank: Bank; source_filename: string; customer_name: string | null; period_start: string | null; period_end: string | null; movement_count: number };

const banks: { id: Bank; label: string; monogram: string; tone: string }[] = [
  { id: "bancolombia", label: "Bancolombia", monogram: "B", tone: "bg-amber-50 text-amber-800" },
  { id: "nequi", label: "Nequi", monogram: "N", tone: "bg-pink-50 text-pink-700" },
  { id: "bbva", label: "BBVA", monogram: "BB", tone: "bg-blue-50 text-blue-700" },
];
const money = (value: number | null | undefined) => value == null ? "—" : new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
const bankLabel = (id: Bank) => banks.find((bank) => bank.id === id)?.label ?? id;

export default function Home() {
  const router = useRouter();
  const [bank, setBank] = useState<Bank>("bancolombia");
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<ExtractResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<StatementListItem[]>([]);
  const [historyError, setHistoryError] = useState("");
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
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
      setResult(data as ExtractResult); setBank(data.bank);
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
      let extracted = data as ExtractResult;
      const statementId = extracted.persistence?.statement_id;
      if (statementId) {
        const saved = await fetch(`/api/statements/${statementId}`, { cache: "no-store" });
        if (saved.ok) extracted = await saved.json() as ExtractResult;
      }
      setResult(extracted);
      setBank(extracted.bank);
      void loadHistory();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo procesar el archivo.");
    } finally { setBusy(false); }
  }

  const title = result?.presentation.document_title ?? "Extractos";

  return (
    <div className="dark-theme min-h-screen xl:flex">
      <aside className="sticky top-0 hidden h-screen w-[224px] shrink-0 flex-col border-r border-[#e6ebe7] bg-white px-4 py-5 xl:flex">
        <div className="flex items-center gap-3 px-1">
          <div className="grid size-10 place-items-center rounded-xl bg-[#176b50] text-sm font-extrabold text-white">F</div>
          <div><div className="text-[17px] font-extrabold tracking-[-.04em] text-[#17251f]">fynconta</div><div className="text-[10px] font-semibold uppercase tracking-[.16em] text-[#8b9690]">Finanzas claras</div></div>
        </div>
        <div className="mt-10 px-2 text-[10px] font-bold uppercase tracking-[.16em] text-[#98a29c]">Espacio de trabajo</div>
        <button className="relative mt-3 flex w-full items-center gap-3 rounded-xl bg-[#edf6f1] px-3.5 py-3 text-left text-[13px] font-semibold text-[#176b50] before:absolute before:bottom-2 before:left-0 before:top-2 before:w-0.5 before:rounded-full before:bg-[#ff6500]">
          <FileText size={17} strokeWidth={1.8} /> Extractos bancarios
        </button>
        <div className="mt-auto rounded-2xl border border-[#e8eee9] bg-[#f9fbf9] p-4">
          <div className="flex items-center gap-2 text-[12px] font-semibold"><ShieldCheck size={16} className="text-[#176b50]" /> Procesamiento privado</div>
          <p className="mt-2 text-[11px] leading-5 text-[#7d8982]">Puedes volver a consultar los datos extraídos de tus extractos.</p>
        </div>
        <div className="mt-5 border-t border-[#edf0ee] pt-4 text-[11px] text-[#9aa39e]">FynConta · Workspace local</div>
      </aside>

      <main className="mx-auto min-w-0 w-full max-w-[1720px] flex-1 px-3 pb-8 pt-4 sm:px-5 lg:px-7 xl:px-8 2xl:px-10">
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
            <div className="mb-1.5 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[.16em] text-[#176b50]"><Sparkles size={13} /> Extractos bancarios</div>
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
            <div className="flex items-center gap-2 border-b border-[#e9edeb] bg-[#fcfdfc] px-4 py-3"><div className="grid size-7 place-items-center rounded-lg bg-[#edf6f1] text-[#176b50]"><FileSpreadsheet size={15} /></div><h2 className="text-[12px] font-bold text-[#34443b]">{result.presentation.summary_title}</h2><span className="ml-auto rounded-full bg-[#f0f3f1] px-2.5 py-1 text-[9px] font-bold text-[#7b8780]">{result.presentation.summary_rows.length} conceptos</span></div>
            <div className="grid gap-x-5 px-3 sm:grid-cols-2 sm:px-4">{result.presentation.summary_rows.map((row, index) => <div key={`${row.label}-${index}`} className="grid min-w-0 grid-cols-[minmax(0,1fr)_38px_minmax(90px,auto)] items-center gap-2 border-b border-[#f0f2f1] py-2.5 last:border-0 sm:[&:nth-last-child(-n+2)]:border-0">
              <span className="truncate text-[10px] font-semibold text-[#59675f] sm:text-[11px]" title={row.label}>{row.label}</span><span className="text-right text-[10px] tabular-nums text-[#86918b]">{row.count}</span><span className="text-right text-[11px] font-semibold tabular-nums text-[#26372e] sm:text-[12px]">{row.value}</span>
            </div>)}</div>
          </section>
        </>}

        {result ? <StatementWorkflow result={result} onRefresh={setResult} /> : <section className="flex min-h-48 flex-col items-center justify-center rounded-2xl border border-[#e5eae6] bg-white px-4 text-center"><div className="grid size-10 place-items-center rounded-full bg-[#f3f7f4] text-[#789286]"><FileText size={18} /></div><p className="mt-3 text-[12px] font-semibold text-[#46554c]">Sin movimientos por ahora</p><p className="mt-1 text-[10px] text-[#929c95]">Selecciona el banco y carga el PDF.</p></section>}
        <footer className="mt-3 flex flex-wrap items-center justify-between gap-2 px-1 text-[9px] text-[#9aa39d]"><span>FynConta · Panel de extractos</span><span className="inline-flex items-center gap-1.5"><ShieldCheck size={12} /> Tus extracciones guardadas</span></footer>
      </main>
    </div>
  );
}

