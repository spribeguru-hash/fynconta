"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, BookOpenCheck, CircleAlert, LoaderCircle, Pencil, Plus, RefreshCw, Save, Search, ShieldCheck, Upload, X } from "lucide-react";

type ChartAccount = { code: string; name: string; category_code: string | null; nature: "DB" | "CR" | null; treasury: "C" | "P" | null; tax_flag: boolean; retention_certificate: string | null; active: boolean };
type Config = {
  accounts: ChartAccount[];
  third_parties: { id: number; identification_type: string; identification_number: string; legal_name: string; role: string; is_preliminary: boolean; is_generic: boolean; active: boolean }[];
  bank_accounts: { id: number; account_number: string; bank_name: string; bank_account_code: string; bank_third_party_id: number | null; bank_third_party?: string }[];
  rules: { id: number; account_number: string; phrase: string; flow: string; document_type: string; counterpart_account_code: string; third_party_strategy: string; auto_post: boolean; active: boolean; priority: number }[];
};
type AccountingDocument = { id: number; document_number: string; document_type: string; document_date: string; description: string; amount: number; status: string; third_party: string; identification_number: string; lines: { account_code: string; debit: number; credit: number }[] };

const empty: Config = { accounts: [], third_parties: [], bank_accounts: [], rules: [] };
const field = "h-10 w-full rounded-lg border border-[#e3e9e4] bg-white px-3 text-[11px] outline-none focus:border-[#7ab49a]";
const label = "mb-1.5 block text-[9px] font-bold uppercase tracking-wide text-[#859089]";

export default function AccountingConfigPage() {
  const [config, setConfig] = useState<Config>(empty);
  const [documents, setDocuments] = useState<AccountingDocument[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [accountQuery, setAccountQuery] = useState("");
  const [editingAccount, setEditingAccount] = useState<ChartAccount | null>(null);
  const [importingPuc, setImportingPuc] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const response = await fetch("/api/accounting/config", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? "No se pudo cargar la configuración.");
      setConfig(data);
      const docsResponse = await fetch("/api/accounting/documents", { cache: "no-store" });
      const docsData = await docsResponse.json();
      if (docsResponse.ok) setDocuments(docsData.documents ?? []);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Error de conexión"); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => {
    let active = true;
    Promise.all([fetch("/api/accounting/config", { cache: "no-store" }), fetch("/api/accounting/documents", { cache: "no-store" })])
      .then(async ([response, docsResponse]) => { const data = await response.json(); const docs = await docsResponse.json(); if (!response.ok) throw new Error(data.detail ?? "No se pudo cargar la configuración."); return { config: data as Config, documents: docsResponse.ok ? (docs.documents ?? []) as AccountingDocument[] : [] }; })
      .then(({ config: nextConfig, documents: nextDocs }) => { if (active) { setConfig(nextConfig); setDocuments(nextDocs); } })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : "Error de conexión"); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);

  async function save(path: string, values: Record<string, unknown>) {
    setError(""); setNotice("");
    const response = await fetch(`/api/accounting/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(values) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail ?? "No se pudo guardar.");
    setNotice("Configuración guardada."); await load();
  }

  async function submit(event: FormEvent<HTMLFormElement>, path: string, parse: (form: FormData) => Record<string, unknown>) {
    event.preventDefault(); const element = event.currentTarget; const form = new FormData(element);
    try { await save(path, parse(form)); element.reset(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "No se pudo guardar."); }
  }

  async function updateAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!editingAccount) return;
    const form = new FormData(event.currentTarget);
    const values = { name: form.get("name"), category_code: form.get("category_code") || null, nature: form.get("nature") || null, treasury: form.get("treasury") || null, tax_flag: form.get("tax_flag") === "on", retention_certificate: form.get("retention_certificate") || null, active: form.get("active") === "on" };
    try {
      const response = await fetch(`/api/accounting/accounts/${encodeURIComponent(editingAccount.code)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(values) });
      const data = await response.json(); if (!response.ok) throw new Error(data.detail ?? "No se pudo actualizar la cuenta.");
      setNotice(`Cuenta ${editingAccount.code} actualizada.`); setEditingAccount(null); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "No se pudo actualizar la cuenta."); }
  }

  async function importPuc(file?: File) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".xlsx")) { setError("Selecciona el Excel XLSX del catálogo PUC."); return; }
    if (file.size > 15 * 1024 * 1024) { setError("El archivo supera 15 MB."); return; }
    setImportingPuc(true); setError(""); setNotice("");
    try {
      const form = new FormData(); form.append("file",file);
      const response = await fetch("/api/accounting/accounts/import", { method: "POST", body: form });
      const data = await response.json(); if (!response.ok) throw new Error(data.detail ?? "No se pudo importar el PUC.");
      setNotice(`Catálogo importado: ${data.imported_count.toLocaleString("es-CO")} cuentas creadas o actualizadas.`); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "No se pudo importar el PUC."); }
    finally { setImportingPuc(false); }
  }

  const filteredAccounts = config.accounts.filter((account) => `${account.code} ${account.name} ${account.category_code ?? ""}`.toLocaleLowerCase("es").includes(accountQuery.trim().toLocaleLowerCase("es"))).slice(0,100);

  async function toggleRule(rule: Config["rules"][number], field: "active" | "auto_post") {
    try {
      const response = await fetch(`/api/accounting/rules/${rule.id}/toggle`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ active: field === "active" ? !rule.active : rule.active, auto_post: field === "auto_post" ? !rule.auto_post : rule.auto_post }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.detail ?? "No se pudo actualizar la regla."); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "No se pudo actualizar."); }
  }

  return <main className="min-h-screen bg-[#f5f7f5] px-3 py-5 sm:px-6 lg:px-10">
    <div className="mx-auto max-w-7xl">
      <header className="mb-5 flex items-center justify-between gap-3"><div><Link href="/" className="mb-3 inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#627068] hover:text-[#176b50]"><ArrowLeft size={14}/> Volver a conciliación</Link><h1 className="text-2xl font-bold tracking-tight text-[#17251f]">Reglas y cuentas PUC</h1><p className="mt-1 text-xs text-[#78847d]">Configura las cuentas y reglas que usa “Generar asientos” en la conciliación.</p></div><button onClick={() => void load()} className="grid size-9 place-items-center rounded-lg border border-[#e3e9e4] bg-white text-[#607067]" aria-label="Actualizar"><RefreshCw size={15}/></button></header>
      {error && <div role="alert" className="mb-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-[11px] text-red-800"><CircleAlert size={15} className="mt-0.5 shrink-0"/>{error}</div>}
      {notice && <div className="mb-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-[11px] text-emerald-800">{notice}</div>}
      <section className="mb-4 grid gap-3 rounded-xl border border-[#e4eae5] bg-white p-4 text-[10px] leading-5 text-[#68756d] sm:grid-cols-2"><div><b className="text-[#34443b]">Reglas CE/CI</b><p>Los débitos generan CE y los abonos generan CI. El sistema contabiliza automáticamente solo reglas activas marcadas para auto contabilizar.</p></div><div><b className="text-[#34443b]">Control</b><p>Un asiento se crea con contrapartida, tercero y movimiento origen. Sin regla, cuenta o tercero válido, el ajuste queda pendiente.</p></div></section>

      <div className="grid gap-4 xl:grid-cols-2">
        <section className="rounded-xl border border-[#e4eae5] bg-white p-4"><div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h2 className="flex items-center gap-2 text-[13px] font-bold"><BookOpenCheck size={16} className="text-[#176b50]"/> Catálogo PUC</h2><label className="flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[#d9e7de] px-3 text-[10px] font-bold text-[#176b50] hover:bg-[#f4faf6]">{importingPuc?<LoaderCircle size={13} className="animate-spin"/>:<Upload size={13}/>} Importar Excel PUC<input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" disabled={importingPuc} onChange={(e)=>{void importPuc(e.target.files?.[0]);e.currentTarget.value="";}}/></label></div>
          <p className="mb-3 text-[9px] leading-4 text-[#86918b]">Importa la hoja con columnas Cuenta, Nombre y Naturaleza. Se guardan también categoría, tesorería e indicadores tributarios. El código queda protegido cuando se usa en una regla o asiento.</p>
          <form onSubmit={(e) => void submit(e,"accounts",(f)=>({code:f.get("code"),name:f.get("name"),nature:f.get("nature")||null,treasury:f.get("treasury")||null,tax_flag:f.get("tax_flag")==="on"}))} className="grid gap-2 sm:grid-cols-[.55fr_1.2fr_.6fr_.7fr_auto]"><label><span className={label}>Código</span><input name="code" required placeholder="530550" className={field}/></label><label><span className={label}>Nombre cuenta</span><input name="name" required placeholder="4X1000" className={field}/></label><label><span className={label}>Naturaleza</span><select name="nature" className={field}><option value="">—</option><option value="DB">DB</option><option value="CR">CR</option></select></label><label><span className={label}>Tesorería</span><select name="treasury" className={field}><option value="">—</option><option value="C">C</option><option value="P">P</option></select></label><button className="mt-auto flex h-10 items-center justify-center gap-1 rounded-lg bg-[#176b50] px-3 text-[10px] font-bold text-white"><Plus size={13}/> Agregar</button></form>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2"><span className="text-[9px] text-[#89948d]">{config.accounts.length.toLocaleString("es-CO")} cuentas · código protegido, datos editables</span><label className="relative w-full sm:w-64"><Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#97a19b]"/><input value={accountQuery} onChange={(e)=>setAccountQuery(e.target.value)} placeholder="Buscar código o nombre" className="h-9 w-full rounded-lg border border-[#e3e9e4] pl-8 pr-3 text-[10px] outline-none focus:border-[#7ab49a]"/></label></div>
          <div className="mt-2 max-h-72 overflow-auto rounded-lg border border-[#edf0ee]">{filteredAccounts.map(a=><div key={a.code} className="flex items-center justify-between gap-2 border-b border-[#f0f2f1] px-3 py-2 text-[9px] last:border-0">{editingAccount?.code===a.code?<form onSubmit={(e)=>void updateAccount(e)} className="grid w-full gap-2 sm:grid-cols-[.4fr_1.2fr_.4fr_.4fr_.6fr_.8fr_auto_auto_auto_auto]"><div className="self-center font-mono font-bold text-[#176b50]">{a.code}</div><input name="name" required defaultValue={a.name} className="h-8 rounded border border-[#e3e9e4] px-2 text-[10px]"/><select name="nature" defaultValue={a.nature??""} className="h-8 rounded border border-[#e3e9e4] px-1"><option value="">—</option><option value="DB">DB</option><option value="CR">CR</option></select><select name="treasury" defaultValue={a.treasury??""} className="h-8 rounded border border-[#e3e9e4] px-1"><option value="">Tes.</option><option value="C">C</option><option value="P">P</option></select><input name="category_code" defaultValue={a.category_code??""} placeholder="Categoría" className="h-8 rounded border border-[#e3e9e4] px-2 text-[9px]"/><input name="retention_certificate" defaultValue={a.retention_certificate??""} placeholder="Retención" className="h-8 rounded border border-[#e3e9e4] px-2 text-[9px]"/><label className="flex items-center gap-1"><input type="checkbox" name="tax_flag" defaultChecked={a.tax_flag}/>Imp.</label><label className="flex items-center gap-1"><input type="checkbox" name="active" defaultChecked={a.active}/>Activa</label><button className="rounded bg-[#176b50] px-2 text-white" aria-label="Guardar"><Save size={13}/></button><button type="button" onClick={()=>setEditingAccount(null)} className="rounded border px-2" aria-label="Cancelar"><X size={13}/></button></form>:<><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-x-2"><b className="font-mono text-[#176b50]">{a.code}</b><span className="truncate font-semibold text-[#526158]">{a.name}</span>{!a.active&&<span className="text-red-600">Inactiva</span>}</div><div className="mt-0.5 flex gap-2 text-[8px] text-[#929c95]"><span>{a.nature??"Sin naturaleza"}</span>{a.category_code&&<span>Cat. {a.category_code}</span>}{a.treasury&&<span>Tesorería {a.treasury}</span>}{a.tax_flag&&<span>Impuesto</span>}{a.retention_certificate&&<span>{a.retention_certificate}</span>}</div></div><button onClick={()=>setEditingAccount(a)} className="grid size-7 shrink-0 place-items-center rounded-md border border-[#e3e9e4] text-[#627068] hover:bg-[#f4faf6]" aria-label={`Editar cuenta ${a.code}`}><Pencil size={12}/></button></>}</div>)}{!config.accounts.length&&<p className="p-3 text-[10px] text-[#929c95]">Importa el Excel PUC del cliente o agrega sus cuentas.</p>}{config.accounts.length>filteredAccounts.length&&<p className="p-2 text-center text-[8px] text-[#89948d]">Muestra 100 resultados. Afina la búsqueda para encontrar más.</p>}</div>
        </section>

        <section className="rounded-xl border border-[#e4eae5] bg-white p-4"><h2 className="mb-3 text-[13px] font-bold">Terceros y terceros genéricos</h2>
          <form onSubmit={(e)=>void submit(e,"third-parties",(f)=>({identification_type:f.get("idtype"),identification_number:f.get("idnum"),legal_name:f.get("name"),role:f.get("role"),is_generic:f.get("generic")==="on"}))} className="grid gap-2 sm:grid-cols-2"><label><span className={label}>Tipo ID</span><select name="idtype" className={field}><option>NIT</option><option>CC</option><option>CE</option></select></label><label><span className={label}>Identificación</span><input name="idnum" required className={field} placeholder="900123456-7"/></label><label><span className={label}>Razón social</span><input name="name" required className={field} placeholder="Nombre del tercero"/></label><label><span className={label}>Rol</span><select name="role" className={field}><option value="supplier">Proveedor</option><option value="customer">Cliente</option><option value="bank">Banco</option><option value="other">Otro</option></select></label><label className="flex items-center gap-2 text-[10px] text-[#5f6d64] sm:col-span-2"><input type="checkbox" name="generic"/> Marcar como tercero genérico del rol (ej. Proveedores Varios)</label><button className="flex h-10 items-center justify-center gap-1 rounded-lg bg-[#176b50] px-3 text-[10px] font-bold text-white sm:col-span-2"><Save size={13}/> Guardar tercero</button></form>
          <div className="mt-3 max-h-36 overflow-auto rounded-lg border border-[#edf0ee]">{config.third_parties.slice(0,60).map(p=><div key={p.id} className="flex justify-between gap-2 border-b border-[#f0f2f1] px-3 py-2 text-[9px] last:border-0"><span className="truncate font-semibold text-[#526158]">{p.legal_name}{p.is_generic?" · Genérico":""}{p.is_preliminary?" · Pendiente validar":""}</span><span className="shrink-0 font-mono text-[#89948d]">{p.identification_type} {p.identification_number}</span></div>)}</div>
        </section>

        <section className="rounded-xl border border-[#e4eae5] bg-white p-4"><h2 className="mb-3 text-[13px] font-bold">Cuenta bancaria contable</h2>
          <form onSubmit={(e)=>void submit(e,"bank-accounts",(f)=>({account_number:f.get("number"),bank_name:f.get("bank"),bank_account_code:f.get("code"),bank_third_party_id:f.get("party")?Number(f.get("party")):null}))} className="grid gap-2 sm:grid-cols-2"><label><span className={label}>Número de cuenta banco</span><input name="number" required className={field}/></label><label><span className={label}>Banco</span><input name="bank" required placeholder="Bancolombia" className={field}/></label><label><span className={label}>Cuenta PUC de bancos</span><select name="code" required className={field}><option value="">Selecciona cuenta</option>{config.accounts.filter(a=>a.active).map(a=><option key={a.code} value={a.code}>{a.code} · {a.name}</option>)}</select></label><label><span className={label}>Tercero banco</span><select name="party" className={field}><option value="">Selecciona tercero</option>{config.third_parties.filter(p=>p.role==="bank").map(p=><option key={p.id} value={p.id}>{p.legal_name} · {p.identification_number}</option>)}</select></label><button className="flex h-10 items-center justify-center gap-1 rounded-lg bg-[#176b50] px-3 text-[10px] font-bold text-white sm:col-span-2"><Save size={13}/> Guardar cuenta</button></form>
          <div className="mt-3 space-y-1">{config.bank_accounts.map(b=><div key={b.id} className="rounded-lg bg-[#f8faf8] px-3 py-2 text-[10px] text-[#526158]">{b.bank_name} · {b.account_number} → {b.bank_account_code}</div>)}</div>
        </section>

        <section className="rounded-xl border border-[#e4eae5] bg-white p-4"><h2 className="mb-3 text-[13px] font-bold">Reglas de contabilización</h2>
          <form onSubmit={(e)=>void submit(e,"rules",(f)=>{const flow=String(f.get("flow"));return {account_number:f.get("number"),phrase:f.get("phrase"),flow,document_type:flow==="debit"?"CE":"CI",counterpart_account_code:f.get("code"),third_party_strategy:f.get("strategy"),auto_post:f.get("auto")==="on",priority:Number(f.get("priority")||100)}})} className="grid gap-2 sm:grid-cols-2"><label><span className={label}>Cuenta bancaria</span><select name="number" required className={field}><option value="">Selecciona cuenta</option>{config.bank_accounts.map(b=><option key={b.id} value={b.account_number}>{b.bank_name} · {b.account_number}</option>)}</select></label><label><span className={label}>Glosa contiene</span><input name="phrase" required placeholder="GRAVAMEN, COMISION, INTERESES" className={field}/></label><label><span className={label}>Movimiento</span><select name="flow" className={field}><option value="debit">Cargo / salida → CE</option><option value="credit">Abono / entrada → CI</option></select></label><label><span className={label}>Contrapartida PUC</span><select name="code" required className={field}><option value="">Selecciona cuenta</option>{config.accounts.filter(a=>a.active).map(a=><option key={a.code} value={a.code}>{a.code} · {a.name}</option>)}</select></label><label><span className={label}>Tercero</span><select name="strategy" className={field}><option value="bank">Banco configurado</option><option value="nit_or_preliminary">NIT/CC de glosa o tercero provisional</option><option value="generic_supplier">Proveedores Varios</option><option value="generic_customer">Clientes Varios</option></select></label><label><span className={label}>Prioridad (menor primero)</span><input name="priority" type="number" defaultValue="100" className={field}/></label><label className="flex items-center gap-2 text-[10px] text-[#5f6d64] sm:col-span-2"><input type="checkbox" name="auto"/> Contabilizar automáticamente al conciliar cuando la regla y tercero estén resueltos</label><button className="flex h-10 items-center justify-center gap-1 rounded-lg bg-[#176b50] px-3 text-[10px] font-bold text-white sm:col-span-2"><Plus size={13}/> Crear regla</button></form>
          <div className="mt-3 space-y-1.5">{config.rules.map(r=><div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#edf0ee] px-3 py-2 text-[9px]"><div className="min-w-0"><b className="text-[#34443b]">{r.document_type} · {r.phrase}</b><span className="ml-2 text-[#78847d]">{r.counterpart_account_code} · {r.third_party_strategy}</span></div><div className="flex gap-1.5"><button onClick={()=>void toggleRule(r,"auto_post")} className={`rounded-md px-2 py-1 font-bold ${r.auto_post?"bg-[#edf6f1] text-[#176b50]":"bg-amber-50 text-amber-800"}`}>{r.auto_post?"Auto":"Manual"}</button><button onClick={()=>void toggleRule(r,"active")} className={`rounded-md px-2 py-1 font-bold ${r.active?"bg-[#edf6f1] text-[#176b50]":"bg-[#f2f3f2] text-[#78847d]"}`}>{r.active?"Activa":"Inactiva"}</button></div></div>)}{!config.rules.length&&<p className="text-[10px] text-[#929c95]">No hay reglas creadas.</p>}</div>
        </section>
      </div>
      <section className="mt-4 overflow-hidden rounded-xl border border-[#e4eae5] bg-white">
        <div className="flex items-center justify-between border-b border-[#edf0ee] px-4 py-3"><div><h2 className="text-[13px] font-bold text-[#34443b]">Comprobantes generados</h2><p className="mt-1 text-[10px] text-[#89948d]">Asientos CE/CI creados desde movimientos sin registro previo.</p></div><span className="rounded-full bg-[#edf6f1] px-2.5 py-1 text-[9px] font-bold text-[#176b50]">{documents.length} contabilizados</span></div>
        <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left"><thead><tr className="bg-[#f8faf8] text-[9px] uppercase tracking-wide text-[#89948d]"><th className="px-3 py-2.5">Documento</th><th className="px-3 py-2.5">Fecha / tercero</th><th className="px-3 py-2.5">Concepto</th><th className="px-3 py-2.5 text-right">Débito</th><th className="px-3 py-2.5 text-right">Crédito</th></tr></thead><tbody className="divide-y divide-[#f0f2f1]">{documents.map((doc)=><tr key={doc.id} className="text-[10px] hover:bg-[#fafcfa]"><td className="px-3 py-2.5"><b className="text-[#176b50]">{doc.document_number}</b><div className="mt-0.5 text-[9px] text-[#8b9690]">{doc.document_type} · {doc.status}</div></td><td className="px-3 py-2.5 text-[#57655c]">{doc.document_date}<div className="mt-0.5">{doc.third_party} · {doc.identification_number}</div></td><td className="max-w-64 truncate px-3 py-2.5 text-[#57655c]" title={doc.description}>{doc.description}</td><td className="px-3 py-2.5 text-right font-mono">{doc.lines.reduce((sum,line)=>sum+Number(line.debit),0).toLocaleString("es-CO",{minimumFractionDigits:2})}</td><td className="px-3 py-2.5 text-right font-mono">{doc.lines.reduce((sum,line)=>sum+Number(line.credit),0).toLocaleString("es-CO",{minimumFractionDigits:2})}</td></tr>)}</tbody></table>{!documents.length&&<p className="px-4 py-8 text-center text-[10px] text-[#929c95]">Aún no hay comprobantes. Configura una regla automática o contabiliza una propuesta desde la conciliación.</p>}</div>
      </section>
      {busy && <div className="fixed bottom-4 right-4 flex items-center gap-2 rounded-lg bg-white px-3 py-2 text-[10px] text-[#68756d] shadow"><LoaderCircle size={14} className="animate-spin"/> Actualizando</div>}
      <div className="mt-4 flex items-start gap-2 text-[9px] leading-5 text-[#89948d]"><ShieldCheck size={13} className="mt-0.5 shrink-0"/>Verifica el catálogo y las reglas con el responsable contable antes de activar contabilización automática. Cada cliente conserva su propia configuración.</div>
    </div>
  </main>;
}
