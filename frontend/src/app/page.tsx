"use client";

import { useRouter } from "next/navigation";
import Image from "next/image";
import {
  ArrowDownToLine, ArrowRight, ArrowUpRight, Building2, Check, ChevronDown, CircleAlert,
  FileSpreadsheet, FileText, Landmark, LoaderCircle, ShieldCheck, Sparkles, Wallet, X, Menu, LayoutDashboard, Clock3,
} from "lucide-react";
import { ChangeEvent, DragEvent, useEffect, useRef, useState } from "react";
import type { Bank, ExtractResult } from "@/lib/statement-types";
import { formatDate, StatementWorkflow } from "./statement-workflow";
type StatementListItem = { id: number; bank: Bank; source_filename: string; customer_name: string | null; period_start: string | null; period_end: string | null; movement_count: number };

const banks: { id: Bank; label: string; monogram: string; tone: string }[] = [
  { id: "bancolombia", label: "Bancolombia", monogram: "B", tone: "bg-warning/10 text-warning" },
  { id: "nequi", label: "Nequi", monogram: "N", tone: "bg-raised text-muted" },
  { id: "bbva", label: "BBVA", monogram: "BB", tone: "bg-info/10 text-info" },
];
const money = (value: number | null | undefined) => value == null ? "—" : new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
const bankLabel = (id: Bank) => banks.find((bank) => bank.id === id)?.label ?? id;
const dateLabels = new Set(["Desde", "Hasta", "Fecha de corte", "Pagos de intereses desde"]);
const formatPanelValue = (label: string, value: string) => {
  if (dateLabels.has(label)) return formatDate(value) || value;
  return value.replace(/(\d{4})[/-](\d{1,2})[/-](\d{1,2})/g, (match, year, month, day) => formatDate(`${year}-${month}-${day}`) || match);
};

export default function Home() {
  const router = useRouter();
  const [bank, setBank] = useState<Bank>("bancolombia");
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<ExtractResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<StatementListItem[]>([]);
  const [historyError, setHistoryError] = useState("");
  const [mobileNav, setMobileNav] = useState(false);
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
    <div className="dark-theme min-h-screen">
      {mobileNav && <button aria-label="Cerrar menú" onClick={() => setMobileNav(false)} className="fixed inset-0 z-40 bg-black/65 backdrop-blur-sm xl:hidden" />}
      <aside className={`fixed inset-y-0 left-0 z-50 flex w-[268px] shrink-0 flex-col border-r border-white/[0.08] bg-sidebar px-4 py-5 transition-transform duration-200 xl:translate-x-0 ${mobileNav ? "translate-x-0" : "-translate-x-full"}`}>
        <div className="flex items-center gap-3 px-1">
          <Image src="/brand/fynconta-mark.png" alt="FynConta" width={44} height={44} className="size-11 rounded-xl object-cover" />
          <div><div className="text-[17px] font-extrabold tracking-[-.04em] text-foreground">fynconta</div><div className="text-[10px] font-semibold uppercase tracking-[.16em] text-dim">Finanzas claras</div></div>
          <button onClick={() => setMobileNav(false)} aria-label="Cerrar menú" className="ml-auto grid size-8 place-items-center rounded-lg text-muted hover:bg-white/5 xl:hidden"><X size={17}/></button>
        </div>
        <div className="mt-10 px-2 text-[10px] font-bold uppercase tracking-[.16em] text-dim">Espacio de trabajo</div>
        <nav className="mt-3 space-y-1">
          <a href="#inicio" onClick={() => setMobileNav(false)} className="app-nav-item app-nav-item-active"><LayoutDashboard size={16}/> Panel de extractos</a>
          <a href="#movimientos" onClick={() => setMobileNav(false)} className="app-nav-item"><FileText size={16}/> Movimientos</a>
          {history.length > 0 && <a href="#historial" onClick={() => setMobileNav(false)} className="app-nav-item"><Clock3 size={16}/> Historial guardado</a>}
        </nav>
        <div className="mt-auto rounded-2xl border border-white/[0.08] bg-raised p-4">
          <div className="flex items-center gap-2 text-[12px] font-semibold"><ShieldCheck size={16} className="text-accent" /> Procesamiento privado</div>
          <p className="mt-2 text-[11px] leading-5 text-muted">Puedes volver a consultar los datos extraídos de tus extractos.</p>
        </div>
        <div className="mt-5 border-t border-white/[0.06] pt-4 text-[11px] text-dim">FynConta · Área de trabajo</div>
      </aside>
      <main id="inicio" className="min-w-0 w-full pb-8 pl-0 pt-3 sm:pt-5 xl:pl-[268px]">
       <div className="w-full px-3 sm:px-5 lg:px-8 2xl:px-10">
        <header className="sticky top-0 z-30 -mx-3 mb-6 flex min-h-14 items-center justify-between gap-3 border-b border-white/[0.06] bg-background/90 px-3 backdrop-blur-xl sm:-mx-5 sm:px-5 lg:-mx-8 lg:px-8 2xl:-mx-10 2xl:px-10">
          <div className="flex items-center gap-3">
            <button onClick={() => setMobileNav(true)} aria-label="Abrir menú" className="grid size-9 place-items-center rounded-xl border border-white/[0.08] bg-surface text-muted xl:hidden"><Menu size={17}/></button>
            <div className="text-[11px] font-medium text-muted">Área de trabajo <span className="mx-2 text-dim">/</span> Extractos</div>
          </div>
          <div className="ml-auto flex items-center gap-2.5">
            <div className="hidden items-center gap-2 rounded-full border border-white/[0.08] bg-surface px-3 py-2 text-[11px] font-semibold text-muted sm:flex"><span className="size-1.5 rounded-full bg-positive" /> Datos protegidos</div>
            <button onClick={async () => { await fetch("/api/auth/logout", { method: "POST" }); router.push("/login"); }} className="app-button-secondary px-3 text-[11px]">Cerrar sesión</button>
          </div>
        </header>
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="mb-1.5 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[.16em] text-accent"><Sparkles size={13} /> Extractos bancarios</div>
            <h1 className="text-[26px] font-bold leading-tight tracking-[-.045em] text-foreground sm:text-[32px]">{title}</h1>
            <p className="mt-1 text-[12px] text-muted">{result ? `${bankLabel(result.bank)} · ${result.filename}` : "Tus extractos, listos para revisar."}</p>
          </div>
          {result && <div className={`flex items-center gap-2 rounded-full border px-3 py-2 text-[11px] font-semibold ${verified ? "border-positive/20 bg-positive/10 text-positive" : "border-warning/20 bg-warning/10 text-warning"}`}>
            {verified ? <Check size={14} /> : <CircleAlert size={14} />} {verified ? "Extracción completa" : "Revisar extracción"}
          </div>}
        </div>

        {(history.length > 0 || historyError) && <section id="historial" className="app-card mb-3 flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5">
          <div><div className="text-[10px] font-bold text-foreground">Extractos guardados</div><div className="mt-0.5 text-[9px] text-dim">{historyError || `${history.length} extracto${history.length === 1 ? "" : "s"} en PostgreSQL`}</div></div>
          {history.length > 0 && <select defaultValue="" onChange={(e) => void openSavedStatement(e.target.value)} className="h-9 min-w-56 max-w-full rounded-lg border border-white/[0.08] bg-surface px-3 text-[10px] text-foreground"><option value="">Abrir un extracto anterior…</option>{history.map((item) => <option key={item.id} value={item.id}>{bankLabel(item.bank)} · {item.customer_name || "Sin titular"} · {formatDate(item.period_start) || "Sin período"} · {item.movement_count} movimientos</option>)}</select>}
        </section>}

        <section className="mb-4 grid gap-3 app-card p-3 shadow-[0_1px_2px_rgba(20,40,30,.025)] md:grid-cols-[220px_minmax(0,1fr)_190px] md:items-center md:p-4">
          <label className="relative block">
            <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[.12em] text-dim">Banco</span>
            <select value={bank} onChange={(e) => setBank(e.target.value as Bank)} className="h-10 w-full appearance-none rounded-xl border border-white/[0.08] bg-raised pl-3 pr-9 text-[12px] font-semibold text-foreground outline-none transition focus:border-accent/60 focus:ring-3 focus:ring-[#176b50]/10">
              {banks.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select><ChevronDown size={15} className="pointer-events-none absolute bottom-3 right-3 text-dim" />
          </label>
          <div onDragOver={(e) => e.preventDefault()} onDrop={onDrop} onClick={() => inputRef.current?.click()} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") inputRef.current?.click(); }} className="flex min-h-14 cursor-pointer items-center gap-3 rounded-xl border border-dashed border-white/[0.14] bg-raised px-3.5 py-2.5 transition hover:border-accent/60 hover:bg-raised">
            <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface text-accent shadow-sm"><ArrowDownToLine size={17} /></div>
            <div className="min-w-0 flex-1"><div className="truncate text-[12px] font-semibold text-foreground">{file?.name ?? "Suelta tu extracto PDF aquí"}</div><div className="mt-0.5 text-[10px] text-dim">{file ? `${(file.size / 1024 / 1024).toFixed(2)} MB · Cambiar archivo` : "PDF de hasta 25 MB · o explora tu equipo"}</div></div>
            {file && <button onClick={(e) => { e.stopPropagation(); setFile(null); if (inputRef.current) inputRef.current.value = ""; }} className="grid size-7 place-items-center rounded-lg text-dim hover:bg-surface hover:text-muted" aria-label="Quitar archivo"><X size={15} /></button>}
            <input ref={inputRef} type="file" accept="application/pdf,.pdf" className="hidden" onChange={onFileChange} />
          </div>
          <button onClick={processFile} disabled={busy || !file} className="app-button-primary h-10 px-4 text-[12px] disabled:cursor-not-allowed disabled:opacity-45">
            {busy ? <LoaderCircle size={15} className="animate-spin" /> : <Sparkles size={15} />} {busy ? "Procesando…" : "Procesar extracto"} {!busy && <ArrowRight size={15} />}
          </button>
          {error && <div className="md:col-span-3 flex items-center gap-2 rounded-lg bg-negative/10 px-3 py-2 text-[11px] font-medium text-negative"><CircleAlert size={14} /> {error}</div>}
        </section>

        {result && <>
          <section className="mb-4 grid gap-3 md:grid-cols-2">
            {result.presentation.header_panels.map((panel, index) => <article key={`${panel.title}-${index}`} className="overflow-hidden app-card">
              <div className="flex items-center gap-2.5 border-b border-white/[0.06] bg-raised px-4 py-3"><span className="grid size-7 place-items-center rounded-lg bg-accent/10 text-accent">{index === 0 ? <Building2 size={15} /> : <Wallet size={15} />}</span><h2 className="text-[12px] font-bold text-foreground">{panel.title}</h2></div>
              <div className="px-4 py-1">{panel.rows.filter((row) => row.value).map((row, rowIndex) => <div key={`${row.label}-${rowIndex}`} className="grid grid-cols-[minmax(100px,.8fr)_minmax(0,1.2fr)] items-start gap-3 border-b border-white/[0.05] py-2 last:border-0"><span className="text-[10px] font-semibold text-muted">{row.label}</span><span className="min-w-0 break-words text-right text-[11px] font-semibold text-foreground" title={formatPanelValue(row.label, row.value)}>{formatPanelValue(row.label, row.value)}</span></div>)}</div>
            </article>)}
          </section>

          <section className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
            {[
              { label: "Saldo inicial", value: summary["saldo anterior"], Icon: Wallet, tone: "text-positive bg-positive/10" },
              { label: "Total ingresos", value: summary["total abonos"], Icon: ArrowDownToLine, tone: "text-positive bg-positive/10" },
              { label: "Total egresos", value: summary["total cargos"], Icon: ArrowUpRight, tone: "text-negative bg-negative/10" },
              { label: "Saldo final", value: summary["saldo actual"], Icon: Landmark, tone: "text-info bg-info/10" },
            ].map(({ label, value, Icon, tone }) => <article key={label} className="min-w-0 app-card p-3.5 shadow-[0_1px_2px_rgba(20,40,30,.02)] sm:p-4">
              <div className="flex items-center justify-between gap-2"><span className="text-[10px] font-semibold text-muted sm:text-[11px]">{label}</span><span className={`grid size-7 shrink-0 place-items-center rounded-lg ${tone}`}><Icon size={14} /></span></div>
              <div className="mt-2 truncate text-[17px] font-bold tracking-[-.035em] text-foreground sm:text-xl">{money(value)}</div>
            </article>)}
          </section>

          <section className="mb-4 overflow-hidden app-card">
            <div className="flex items-center gap-2 border-b border-white/[0.06] bg-raised px-4 py-3"><div className="grid size-7 place-items-center rounded-lg bg-accent/10 text-accent"><FileSpreadsheet size={15} /></div><h2 className="text-[12px] font-bold text-foreground">{result.presentation.summary_title}</h2><span className="ml-auto rounded-full bg-raised px-2.5 py-1 text-[9px] font-bold text-muted">{result.presentation.summary_rows.length} conceptos</span></div>
            <div className="grid gap-x-5 px-3 sm:grid-cols-2 sm:px-4">{result.presentation.summary_rows.map((row, index) => <div key={`${row.label}-${index}`} className="grid min-w-0 grid-cols-[minmax(0,1fr)_38px_minmax(90px,auto)] items-center gap-2 border-b border-white/[0.05] py-2.5 last:border-0 sm:[&:nth-last-child(-n+2)]:border-0">
              <span className="truncate text-[10px] font-semibold text-muted sm:text-[11px]" title={row.label}>{row.label}</span><span className="text-right text-[10px] tabular-nums text-dim">{row.count}</span><span className="text-right text-[11px] font-semibold tabular-nums text-foreground sm:text-[12px]">{row.value}</span>
            </div>)}</div>
          </section>
        </>}

        {result ? <StatementWorkflow result={result} onRefresh={setResult} /> : <section className="flex min-h-48 flex-col items-center justify-center app-card px-4 text-center"><div className="grid size-10 place-items-center rounded-full bg-raised text-muted"><FileText size={18} /></div><p className="mt-3 text-[12px] font-semibold text-muted">Sin movimientos por ahora</p><p className="mt-1 text-[10px] text-dim">Selecciona el banco y carga el PDF.</p></section>}
        <footer className="mt-3 flex flex-wrap items-center justify-between gap-2 px-1 text-[9px] text-dim"><span>FynConta · Panel de extractos</span><span className="inline-flex items-center gap-1.5"><ShieldCheck size={12} /> Tus extracciones guardadas</span></footer>
       </div>
      </main>
    </div>
  );
}

