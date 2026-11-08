"use client";

import ExcelJS from "exceljs";
import { FormEvent, useMemo, useState } from "react";
import { ArrowDownToLine, Check, ChevronDown, CircleAlert, FileSpreadsheet, LoaderCircle, RotateCcw, Search, Sparkles } from "lucide-react";
import { apiError, refreshSavedStatement } from "@/lib/statement-workflow-api";
import { PUC_ACCOUNTS } from "@/lib/statement-types-data";
import type { ExtractResult, Movement } from "@/lib/statement-types";

type Props = { result: ExtractResult; onRefresh: (result: ExtractResult) => void };
type Target = "aliaddo" | "siigo" | "worldoffice" | "helisa" | "universal";

const software: Array<{ id: Target; name: string; description: string }> = [
  { id: "aliaddo", name: "ALIADDO", description: "Plantilla de asientos CI / CE" },
  { id: "siigo", name: "Siigo Nube", description: "Comprobantes contables" },
  { id: "worldoffice", name: "World Office", description: "Movimientos y terceros" },
  { id: "helisa", name: "Helisa", description: "Asientos contables" },
  { id: "universal", name: "Excel universal", description: "Libro diario con partida doble" },
];
const bankAccountOptions = [
  ["111005", "111005 · Bancos - Cuenta corriente general"],
  ["111010", "111010 · Bancos - Cuenta de ahorros general"],
  ["11100102", "11100102 · BBVA Cuenta Corriente"],
  ["11100501", "11100501 · Bancolombia Corriente"],
  ["11101001", "11101001 · Bancolombia Ahorros"],
  ["11100502", "11100502 · Banco Davivienda"],
  ["11100503", "11100503 · Banco de Bogotá"],
];
const bankNits: Record<string, string> = { bbva: "860003020", bancolombia: "890903938", nequi: "901437179" };
const bankNames: Record<string, string> = { bbva: "BBVA", bancolombia: "Bancolombia", nequi: "Nequi" };
const cents = (value: string | number | null | undefined) => Math.round((Number(value) || 0) * 100);
const money = (value: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
const formatDate = (value: string | null | undefined, periodStart?: string, periodEnd?: string) => {
  const raw = (value ?? "").trim();
  const iso = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return `${iso[3].padStart(2, "0")}/${iso[2].padStart(2, "0")}/${iso[1]}`;

  const local = raw.match(/^(\d{1,2})[/.\-](\d{1,2})(?:[/.\-](\d{2,4}))?$/);
  if (!local) return "";
  const day = Number(local[1]);
  const month = Number(local[2]);
  let year = local[3] ? Number(local[3]) : Number((periodStart ?? periodEnd ?? "").match(/(?:^|\D)(\d{4})(?:\D|$)/)?.[1]);
  if (year > 0 && year < 100) year += year < 50 ? 2000 : 1900;
  const startYear = Number((periodStart ?? "").match(/(?:^|\D)(\d{4})(?:\D|$)/)?.[1]);
  const endYear = Number((periodEnd ?? "").match(/(?:^|\D)(\d{4})(?:\D|$)/)?.[1]);
  const startText = periodStart ?? "";
  const startMonth = Number(startText.match(/^\d{4}[-/](\d{1,2})[-/]/)?.[1] ?? startText.match(/^\d{1,2}[-/](\d{1,2})[-/]\d{4}$/)?.[1]);
  if (!local[3] && startYear && endYear > startYear && month < startMonth) year = endYear;
  if (!year || month < 1 || month > 12 || day < 1 || day > new Date(year, month, 0).getDate()) return "";
  return `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}/${year}`;
};

type Reconciliation = { expected: number; closing: number; difference: number; status: "cuadra" | "diferencia" | "incompleto"; movementDifference: number };
function computeReconciliation(result: ExtractResult): Reconciliation {
  const summary = result.summary;
  const opening = cents(summary["saldo anterior"]);
  let credits = cents(summary["total abonos"]);
  const interest = cents(summary["intereses recibidos"]);
  let debits = cents(summary["total cargos"]);
  const iva = cents(summary.iva);
  const gmf = cents(summary.gmf);
  const withholding = cents(summary.retenciones);
  const closing = cents(summary["saldo actual"]);
  const movementCredits = result.transactions.reduce((sum, row) => sum + cents(row.credit), 0);
  const movementDebits = result.transactions.reduce((sum, row) => sum + cents(row.debit), 0);
  if (credits === 0 && movementCredits > 0) credits = movementCredits;
  if (debits === 0 && movementDebits > 0) debits = movementDebits;
  let expected = opening + credits + interest - debits - iva - gmf - withholding;
  let difference = expected - closing;
  if (difference !== 0 && (iva > 0 || gmf > 0 || withholding > 0)) {
    const alternate = opening + credits + interest - debits;
    if (Math.abs(alternate - closing) < Math.abs(difference)) {
      expected = alternate;
      difference = alternate - closing;
    }
  }
  const hasData = opening !== 0 || closing !== 0;
  return {
    expected,
    closing,
    difference,
    status: hasData ? difference === 0 ? "cuadra" : "diferencia" : "incompleto",
    movementDifference: movementCredits - movementDebits - (closing - opening),
  };
}

type Line = { code: string; name: string; nit: string; thirdParty: string; description: string; debit: number; credit: number };
type Voucher = { number: number; type: "CI" | "CE"; date: string; description: string; lines: Line[] };
function buildVouchers(rows: Movement[], result: ExtractResult, bankCode: string) {
  const sorted = [...rows].sort((a, b) => (a.date || "").localeCompare(b.date || "") || (a.document || "").localeCompare(b.document || "") || (a.id ?? 0) - (b.id ?? 0));
  const vouchers: Voucher[] = [];
  const excluded: Array<{ description: string; reason: string }> = [];
  let number = 0;
  const bankName = bankNames[result.bank] ?? result.bank;
  const account = PUC_ACCOUNTS.find((item) => item.code === bankCode);
  const bankAccountName = account?.name ?? `Banco ${bankName}`;
  for (const row of sorted) {
    const debit = cents(row.debit);
    const credit = cents(row.credit);
    const amount = debit || credit;
    if (amount <= 0) { excluded.push({ description: row.description, reason: "Sin importe." }); continue; }
    const code = row.puc_account ?? "";
    const counterpart = PUC_ACCOUNTS.find((item) => item.code === code);
    if (!counterpart) { excluded.push({ description: row.description, reason: "Sin cuenta contable asignada." }); continue; }
    number += 1;
    const description = (row.description || "Movimiento bancario").slice(0, 160);
    const bankLine = { code: bankCode, name: bankAccountName, nit: bankNits[result.bank] ?? "", thirdParty: bankName, description };
    const counterpartLine = { code, name: row.puc_name || counterpart.name, nit: row.third_party_id || "", thirdParty: row.third_party_name || "", description };
    vouchers.push({
      number, type: debit > 0 ? "CE" : "CI", date: row.date, description,
      lines: debit > 0
        ? [{ ...counterpartLine, debit, credit: 0 }, { ...bankLine, debit: 0, credit: debit }]
        : [{ ...bankLine, debit: credit, credit: 0 }, { ...counterpartLine, debit: 0, credit }],
    });
  }
  return { vouchers, excluded };
}

function downloadBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 500);
}

function exportRawCsv(result: ExtractResult) {
  const headers = ["Fecha", "Descripción", "Sucursal", "Documento", "Débito", "Crédito", "Saldo", "Cuenta PUC", "Tercero", "Estado"];
  const rows = result.transactions.map((row) => [row.date, row.description, row.branch ?? "", row.document ?? "", row.debit ? -Math.abs(row.debit) : 0, row.credit ? Math.abs(row.credit) : 0, row.balance ?? "", row.puc_account ?? "", row.third_party_name ?? "", row.status ?? ""]);
  const csv = [headers, ...rows].map((row) => row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(",")).join("\r\n");
  downloadBlob("fynconta-movimientos.csv", new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }));
}

async function exportRawXlsx(result: ExtractResult) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "FynConta";
  const sheet = wb.addWorksheet("Movimientos", { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.addRow(["Fecha", "Descripción", "Sucursal", "Documento", "Débito", "Crédito", "Saldo", "Cuenta PUC", "Nombre cuenta", "Tercero", "NIT / Identificación", "Categoría", "Estado"]);
  [14, 48, 22, 18, 16, 16, 16, 16, 34, 32, 20, 24, 16].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
  for (const row of result.transactions) sheet.addRow([row.date, row.description, row.branch ?? "", row.document ?? "", row.debit ? -Math.abs(row.debit) : 0, row.credit ? Math.abs(row.credit) : 0, row.balance ?? "", row.puc_account ?? "", row.puc_name ?? "", row.third_party_name ?? "", row.third_party_id ?? "", row.category ?? "", row.status ?? ""]);
  setHeader(sheet, "FF176B50");
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  for (let row = 2; row <= sheet.rowCount; row++) for (const column of [5, 6, 7]) sheet.getCell(row, column).numFmt = '"$" #,##0.00;[Red]-"$" #,##0.00;–';
  const buffer = await wb.xlsx.writeBuffer();
  downloadBlob("fynconta-movimientos.xlsx", new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
}

function setHeader(sheet: ExcelJS.Worksheet, color = "FFDCFCE7") {
  const row = sheet.getRow(1);
  row.font = { bold: true, color: { argb: "FF17251F" } };
  row.eachCell((cell) => { cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: color } }; });
  row.height = 22;
}

async function createWorkbook(result: ExtractResult, vouchers: Voucher[], target: Target) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "FynConta";
  const sheet = wb.addWorksheet(target === "siigo" ? "Comprobantes" : target === "worldoffice" ? "Movimientos" : target === "universal" ? "Libro Diario" : "Asientos", { views: [{ state: "frozen", ySplit: 1 }] });
  const voucherDate = (value: string) => formatDate(value, result.header.period_start, result.header.period_end);
  if (target === "siigo") {
    sheet.addRow(["Código comprobante", "Consecutivo", "Fecha elaboración", "Sigla moneda", "Tasa de cambio", "Código cuenta contable", "Identificación tercero", "Sucursal", "Descripción", "Débito", "Crédito"]);
    [18, 14, 16, 12, 14, 20, 22, 10, 36, 16, 16].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
    for (const voucher of vouchers) for (const line of voucher.lines) sheet.addRow([voucher.type === "CI" ? "RC" : "CE", voucher.number, voucherDate(voucher.date), "COP", 1, line.code, line.nit || "222222222222", "0", line.description.slice(0, 100), line.debit ? line.debit / 100 : 0, line.credit ? line.credit / 100 : 0]);
  } else if (target === "worldoffice") {
    sheet.addRow(["Documento", "Consecutivo", "Fecha", "Código Cuenta", "Identificación Tercero", "Nombre Tercero", "Centro Costos", "Débito", "Crédito", "Concepto"]);
    [14, 14, 14, 18, 20, 30, 16, 16, 16, 40].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
    for (const voucher of vouchers) for (const line of voucher.lines) sheet.addRow([voucher.type, voucher.number, voucherDate(voucher.date), line.code, line.nit, line.thirdParty, "Oficina Principal", line.debit ? line.debit / 100 : "", line.credit ? line.credit / 100 : "", line.description]);
  } else if (target === "helisa") {
    sheet.addRow(["Documento", "Número", "Fecha", "Cuenta Contable", "NIT / Cédula", "Nombre Contacto", "Débito", "Crédito", "Detalle"]);
    [14, 12, 14, 18, 20, 28, 16, 16, 42].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
    for (const voucher of vouchers) for (const line of voucher.lines) sheet.addRow([voucher.type, voucher.number, voucherDate(voucher.date), line.code, line.nit, line.thirdParty, line.debit ? line.debit / 100 : 0, line.credit ? line.credit / 100 : 0, line.description]);
  } else if (target === "universal") {
    sheet.addRow(["Consecutivo", "Tipo Comprobante", "Fecha", "Código PUC", "Nombre Cuenta PUC", "NIT Tercero", "Razón Social Tercero", "Débito (COP)", "Crédito (COP)", "Concepto / Descripción", "Centro de Costo"]);
    [14, 18, 14, 16, 28, 20, 30, 18, 18, 38, 18].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
    for (const voucher of vouchers) for (const line of voucher.lines) sheet.addRow([voucher.number, voucher.type === "CI" ? "Comprobante de Ingreso (CI)" : "Comprobante de Egreso (CE)", voucherDate(voucher.date), line.code, line.name, line.nit, line.thirdParty, line.debit ? line.debit / 100 : 0, line.credit ? line.credit / 100 : 0, line.description, "Oficina Principal"]);
  } else {
    sheet.addRow(["Tipo documento", "Consecutivo", "Fecha", "Fecha vencimiento", "Codigo cuenta", "Identificación del contacto", "Centro costo", "Debito", "Credito", "Base", "Descripcion", "Descripcion movimiento"]);
    [14, 12, 12, 16, 14, 20, 20, 16, 16, 12, 30, 34].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
    for (const voucher of vouchers) for (const line of voucher.lines) sheet.addRow([voucher.type, voucher.number, voucherDate(voucher.date), voucherDate(voucher.date), line.code, line.nit, "Oficina Principal", line.debit ? line.debit / 100 : "", line.credit ? line.credit / 100 : "", "", line.description, voucher.description]);
  }
  setHeader(sheet, target === "siigo" ? "FFE0F2FE" : target === "worldoffice" ? "FFF3E8FF" : target === "helisa" ? "FFFEF3C7" : "FFDCFCE7");
  const moneyColumns = target === "siigo" ? [10, 11] : target === "worldoffice" ? [8, 9] : target === "helisa" ? [7, 8] : target === "universal" ? [8, 9] : [8, 9];
  for (let row = 2; row <= sheet.rowCount; row++) for (const column of moneyColumns) sheet.getCell(row, column).numFmt = "#,##0.00;[Red]-#,##0.00;–";

  const summary = wb.addWorksheet(target === "aliaddo" ? "Resumen" : "Resumen Extracto");
  summary.getColumn(1).width = 55;
  summary.getColumn(2).width = 24;
  summary.addRow(["Resumen bancario y verificación", ""]).font = { bold: true, size: 13 };
  const summaryRows: Array<[string, string | number, boolean?]> = [
    ["Banco", bankNames[result.bank] ?? result.bank],
    ["Número de cuenta", result.header.account ?? "—"],
    ["Titular", result.header.customer ?? "—"],
    ["Periodo", `${result.header.period_start ?? "—"} al ${result.header.period_end ?? "—"}`],
    ["Saldo anterior", result.summary["saldo anterior"] ?? 0, true],
    ["Total abonos", result.summary["total abonos"] ?? 0, true],
    ["Intereses recibidos", result.summary["intereses recibidos"] ?? 0, true],
    ["Total cargos", result.summary["total cargos"] ?? 0, true],
    ["IVA", result.summary.iva ?? 0, true],
    ["GMF / 4x1000", result.summary.gmf ?? 0, true],
    ["Retenciones", result.summary.retenciones ?? 0, true],
    ["Saldo final", result.summary["saldo actual"] ?? 0, true],
  ];
  for (const [label, value, isMoney] of summaryRows) {
    const row = summary.addRow([label, value]);
    if (isMoney) row.getCell(2).numFmt = "#,##0.00";
  }
  const reconciliation = computeReconciliation(result);
  summary.addRow([]);
  const calculated = summary.addRow(["Saldo calculado según resumen", reconciliation.expected / 100]);
  calculated.getCell(2).numFmt = "#,##0.00";
  const diff = summary.addRow(["Diferencia frente al saldo final", reconciliation.difference / 100]);
  diff.getCell(2).numFmt = "#,##0.00";
  diff.getCell(2).font = { bold: true, color: { argb: reconciliation.difference === 0 ? "FF168457" : "FFB54137" } };
  summary.addRow(["Movimientos del archivo", result.transactions.length]);
  summary.addRow(["Comprobantes exportados", vouchers.length]);
  summary.addRow(["Movimientos excluidos", Math.max(0, result.transactions.length - vouchers.length)]);
  const buffer = await wb.xlsx.writeBuffer();
  return new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

export function StatementWorkflow({ result, onRefresh }: Props) {
  const reconciliation = useMemo(() => computeReconciliation(result), [result]);
  const [target, setTarget] = useState<Target>("aliaddo");
  const [bankCode, setBankCode] = useState(result.bank === "bbva" ? "11100102" : "111005");
  const [customBankCode, setCustomBankCode] = useState("");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const statementId = result.persistence?.statement_id ?? result.statement_id;
  const activeBankCode = customBankCode.trim() || bankCode;
  const plan = useMemo(() => buildVouchers(result.transactions, result, activeBankCode), [result, activeBankCode]);
  const filtered = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase("es");
    return normalized ? result.transactions.filter((row) => Object.values(row).join(" ").toLocaleLowerCase("es").includes(normalized)) : result.transactions;
  }, [result.transactions, query]);
  const pageSize = 15;
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const shown = filtered.slice((page - 1) * pageSize, page * pageSize);

  async function refresh() {
    if (!statementId) return;
    onRefresh(await refreshSavedStatement(statementId));
  }

  async function postAction(path: string, label: string) {
    if (!statementId) return;
    setBusy(label); setMessage("");
    try {
      const response = await fetch(path, { method: "POST" });
      if (!response.ok) throw new Error(await apiError(response));
      const data = await response.json();
      await refresh();
      setMessage(label === "reconcile" ? `${data.movements_reconciled ?? 0} movimientos marcados como conciliados.` : `${data.updated ?? 0} movimientos revisados y reclasificados.`);
    } catch (error) { setMessage(error instanceof Error ? error.message : "No se pudo actualizar el extracto."); }
    finally { setBusy(""); }
  }

  async function setStatus(row: Movement) {
    if (!statementId || !row.id) return;
    const next = row.status === "conciliado" ? "clasificado" : "conciliado";
    setBusy(`status-${row.id}`); setMessage("");
    try {
      const response = await fetch(`/api/statements/${statementId}/movements/${row.id}/status`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: next }) });
      if (!response.ok) throw new Error(await apiError(response));
      await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "No se pudo actualizar el movimiento."); }
    finally { setBusy(""); }
  }

  async function updatePuc(row: Movement, accountCode: string) {
    if (!statementId || !row.id) return;
    setBusy(`puc-${row.id}`); setMessage("");
    try {
      const response = await fetch(`/api/statements/${statementId}/movements/${row.id}/classification`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ account_code: accountCode }) });
      if (!response.ok) throw new Error(await apiError(response));
      await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "No se pudo actualizar la cuenta PUC."); }
    finally { setBusy(""); }
  }

  async function saveThirdParty(event: FormEvent<HTMLFormElement>, row: Movement) {
    event.preventDefault();
    if (!statementId || !row.id) return;
    const form = new FormData(event.currentTarget);
    setBusy(`party-${row.id}`); setMessage("");
    try {
      const response = await fetch(`/api/statements/${statementId}/movements/${row.id}/third-party`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: form.get("name"), identification: form.get("identification") }) });
      if (!response.ok) throw new Error(await apiError(response));
      await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "No se pudo guardar el tercero."); }
    finally { setBusy(""); }
  }

  async function exportExcel() {
    setBusy("export"); setMessage("");
    try {
      const blob = await createWorkbook(result, plan.vouchers, target);
      const base = result.filename.replace(/\.pdf$/i, "").replace(/[^\w-]+/g, "-") || "extracto";
      const softwareName = target === "worldoffice" ? "WorldOffice" : target === "universal" ? "Universal" : target.toUpperCase();
      downloadBlob(`FynConta_${softwareName}_${base}.xlsx`, blob);
    } catch (error) { setMessage(error instanceof Error ? error.message : "No se pudo crear el archivo Excel."); }
    finally { setBusy(""); }
  }

  const statusClass = reconciliation.status === "cuadra" ? "border-[#d8eee3] bg-[#f0faf5] text-[#17724e]" : reconciliation.status === "diferencia" ? "border-red-200 bg-red-50 text-red-700" : "border-amber-200 bg-amber-50 text-amber-800";

  return <div className="mb-4 space-y-3">
    <section className="rounded-2xl border border-[#e5eae6] bg-white p-4 shadow-[0_1px_2px_rgba(20,40,30,.025)]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-[13px] font-bold text-[#34443b]">Verificación del saldo</h2><p className="mt-1 text-[10px] text-[#7c8881]">Compara los valores del resumen del banco y la suma de movimientos detectados.</p></div>
        <span className={`rounded-full border px-3 py-1.5 text-[10px] font-bold ${statusClass}`}>{reconciliation.status === "cuadra" ? "Cuadra" : reconciliation.status === "diferencia" ? "Diferencia" : "Datos incompletos"}</span>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] font-medium tabular-nums text-[#59675f]"><span>{money(cents(result.summary["saldo anterior"]) / 100)}</span><span>+ abonos {money(cents(result.summary["total abonos"]) / 100)}</span><span>+ intereses {money(cents(result.summary["intereses recibidos"]) / 100)}</span><span>− cargos {money(cents(result.summary["total cargos"]) / 100)}</span><span>− IVA {money(cents(result.summary.iva) / 100)}</span><span>− GMF {money(cents(result.summary.gmf) / 100)}</span><span>− retenciones {money(cents(result.summary.retenciones) / 100)}</span><b>= {money(reconciliation.expected / 100)}</b></div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[10px] text-[#758179]"><span>Saldo reportado: <b>{money(reconciliation.closing / 100)}</b></span><span>Diferencia: <b className={reconciliation.difference === 0 ? "text-[#168457]" : "text-[#b54137]"}>{money(reconciliation.difference / 100)}</b></span><span>Diferencia movimientos vs. saldos: <b>{money(reconciliation.movementDifference / 100)}</b></span></div>
    </section>

    <section className="rounded-2xl border border-[#e5eae6] bg-white p-4 shadow-[0_1px_2px_rgba(20,40,30,.025)]">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-[13px] font-bold text-[#34443b]">Clasificación y conciliación</h2><p className="mt-1 text-[10px] text-[#7c8881]">Las cuentas sugeridas se pueden corregir antes de exportar. “Conciliar todo” marca los movimientos como revisados.</p></div><div className="flex flex-wrap gap-2">
        <button onClick={() => void postAction(`/api/statements/${statementId}/reclassify`, "reclassify")} disabled={!statementId || Boolean(busy)} className="flex h-9 items-center gap-1.5 rounded-lg border border-[#d9e7de] px-3 text-[10px] font-bold text-[#176b50] disabled:opacity-45"><Sparkles size={13}/> {busy === "reclassify" ? "Clasificando…" : "Reclasificar"}</button>
        <button onClick={() => void postAction(`/api/statements/${statementId}/reconcile-all`, "reconcile")} disabled={!statementId || Boolean(busy)} className="flex h-9 items-center gap-1.5 rounded-lg bg-[#176b50] px-3 text-[10px] font-bold text-white disabled:opacity-45"><Check size={13}/> {busy === "reconcile" ? "Procesando…" : "Conciliar todo"}</button>
      </div></div>
      <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(180px,1fr)_minmax(180px,1fr)_auto] sm:items-end">
        <label><span className="mb-1 block text-[9px] font-bold uppercase tracking-wide text-[#859089]">Formato de Excel</span><span className="relative block"><select value={target} onChange={(event) => setTarget(event.target.value as Target)} className="h-9 w-full appearance-none rounded-lg border border-[#e3e9e4] bg-white px-3 pr-8 text-[10px] font-semibold text-[#34443b]">{software.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.description}</option>)}</select><ChevronDown size={13} className="pointer-events-none absolute right-3 top-3 text-[#849088]"/></span></label>
        <label><span className="mb-1 block text-[9px] font-bold uppercase tracking-wide text-[#859089]">Cuenta PUC bancaria</span><input value={customBankCode || bankCode} onChange={(event) => setCustomBankCode(event.target.value)} list="bank-puc-options" className="h-9 w-full rounded-lg border border-[#e3e9e4] px-3 text-[10px] font-semibold text-[#34443b]"/><datalist id="bank-puc-options">{bankAccountOptions.map(([code, label]) => <option key={code} value={code}>{label}</option>)}</datalist></label>
        <button onClick={() => void exportExcel()} disabled={plan.vouchers.length === 0 || Boolean(busy)} className="flex h-9 items-center justify-center gap-1.5 rounded-lg bg-[#176b50] px-3 text-[10px] font-bold text-white disabled:opacity-45"><ArrowDownToLine size={13}/>{busy === "export" ? "Creando…" : `Exportar ${plan.vouchers.length} asientos (.xlsx)`}</button>
      </div>
      <div className="mt-2 flex flex-wrap gap-3 text-[9px] text-[#76827a]"><span>{plan.vouchers.length} comprobantes listos</span><span>{plan.excluded.length} movimientos excluidos (sin cuenta PUC o valor)</span><span>Débitos y créditos por comprobante balanceados: sí</span></div>
      {plan.excluded.length > 0 && <details className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[9px] text-amber-800"><summary className="cursor-pointer font-semibold">Ver movimientos que no se exportarán</summary><div className="mt-2 max-h-28 overflow-auto">{plan.excluded.slice(0, 100).map((item, index) => <div key={`${item.description}-${index}`} className="flex justify-between gap-3 border-t border-amber-200/70 py-1"><span className="truncate">{item.description || "Sin descripción"}</span><span className="shrink-0">{item.reason}</span></div>)}{plan.excluded.length > 100 && <p>…y {plan.excluded.length - 100} más.</p>}</div></details>}
      {message && <div className="mt-2 flex items-center gap-2 rounded-lg bg-[#f6f8f6] px-3 py-2 text-[10px] text-[#59675f]"><CircleAlert size={13}/>{message}</div>}
    </section>

    <section className="overflow-hidden rounded-2xl border border-[#e5eae6] bg-white shadow-[0_1px_2px_rgba(20,40,30,.025)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e9edeb] bg-[#fcfdfc] px-4 py-3"><div><h2 className="text-[13px] font-bold text-[#34443b]">Movimientos clasificados</h2><p className="mt-1 text-[10px] text-[#7c8881]">{result.transactions.filter((row) => row.status === "conciliado").length} de {result.transactions.length} conciliados · cambia la cuenta PUC y el tercero antes de exportar.</p></div><div className="flex flex-wrap gap-2"><label className="relative"><Search size={13} className="absolute left-2.5 top-2.5 text-[#97a19b]"/><input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder="Buscar movimiento" className="h-8 w-48 rounded-lg border border-[#e5eae6] bg-white pl-8 pr-2 text-[9px] outline-none focus:border-[#8ebca3]"/></label><button onClick={() => exportRawCsv(result)} className="flex h-8 items-center gap-1 rounded-lg border border-[#e2e8e3] px-2.5 text-[9px] font-semibold text-[#506056]"><ArrowDownToLine size={12}/>CSV</button><button onClick={() => void exportRawXlsx(result)} className="flex h-8 items-center gap-1 rounded-lg border border-[#e2e8e3] px-2.5 text-[9px] font-semibold text-[#506056]"><FileSpreadsheet size={12}/>Excel detallado</button></div></div>
      <div className="overflow-x-auto"><table className="w-full min-w-[1180px] border-collapse text-left"><thead><tr className="bg-[#f8faf8] text-[9px] font-bold uppercase tracking-wide text-[#8a968e]"><th className="px-3 py-2">Fecha / descripción</th><th className="px-3 py-2 text-right">Débito</th><th className="px-3 py-2 text-right">Crédito</th><th className="px-3 py-2">Cuenta PUC</th><th className="px-3 py-2">Tercero</th><th className="px-3 py-2">Estado</th><th className="px-3 py-2">Acción</th></tr></thead><tbody className="divide-y divide-[#f0f2f1]">
        {shown.map((row, index) => <tr key={row.id ?? `${row.date}-${row.description}-${index}`} className="align-top even:bg-[#fcfdfc]"><td className="max-w-[330px] px-3 py-2.5"><div className="text-[9px] text-[#859089]">{row.date}</div><div className="mt-0.5 truncate text-[10px] font-semibold text-[#34443b]" title={row.description}>{row.description}</div><div className="text-[8px] text-[#929c95]">{row.category} · confianza {row.confidence ?? 0}%{row.document ? ` · Ref. ${row.document}` : ""}</div></td><td className="px-3 py-2.5 text-right text-[10px] tabular-nums text-[#a45a53]">{row.debit ? money(Math.abs(row.debit)) : "—"}</td><td className="px-3 py-2.5 text-right text-[10px] tabular-nums text-[#168457]">{row.credit ? money(Math.abs(row.credit)) : "—"}</td>
          <td className="px-3 py-2"><select disabled={!statementId || !row.id || Boolean(busy)} value={row.puc_account ?? ""} onChange={(event) => void updatePuc(row, event.target.value)} className="h-8 max-w-[240px] rounded-md border border-[#e3e9e4] bg-white px-2 text-[9px]"><option value="">Por clasificar</option>{PUC_ACCOUNTS.map((account) => <option key={account.code} value={account.code}>{account.code} · {account.name}</option>)}</select>{row.notes && <div className="mt-1 max-w-[230px] text-[8px] text-amber-700">{row.notes}</div>}</td>
          <td className="min-w-[220px] px-3 py-2"><details><summary className="max-w-[210px] cursor-pointer truncate text-[9px] text-[#59675f]">{row.third_party_name || row.third_party_id || "Editar tercero"}</summary><form onSubmit={(event) => void saveThirdParty(event, row)} className="mt-1 space-y-1"><input name="name" defaultValue={row.third_party_name ?? ""} placeholder="Nombre / razón social" className="h-7 w-full rounded border border-[#e3e9e4] px-2 text-[9px]"/><input name="identification" defaultValue={row.third_party_id ?? ""} placeholder="NIT / identificación" className="h-7 w-full rounded border border-[#e3e9e4] px-2 text-[9px]"/><button disabled={!statementId || !row.id || Boolean(busy)} className="rounded bg-[#176b50] px-2 py-1 text-[8px] font-bold text-white">Guardar tercero</button></form></details></td>
          <td className="px-3 py-2"><span className={`rounded-full px-2 py-1 text-[8px] font-bold ${row.status === "conciliado" ? "bg-[#edf6f1] text-[#176b50]" : row.status === "clasificado" ? "bg-blue-50 text-blue-700" : "bg-amber-50 text-amber-800"}`}>{row.status === "conciliado" ? "Conciliado" : row.status === "clasificado" ? "Clasificado" : "Pendiente"}</span></td>
          <td className="px-3 py-2"><button onClick={() => void setStatus(row)} disabled={!statementId || !row.id || Boolean(busy)} className="flex h-7 items-center gap-1 rounded-md border border-[#e3e9e4] px-2 text-[8px] font-bold text-[#526158] disabled:opacity-45">{busy === `status-${row.id}` ? <LoaderCircle size={11} className="animate-spin"/> : row.status === "conciliado" ? <RotateCcw size={11}/> : <Check size={11}/>} {row.status === "conciliado" ? "Reabrir" : "Conciliar"}</button></td>
        </tr>)}
      </tbody></table></div>
      <div className="flex items-center justify-between border-t border-[#edf0ee] px-4 py-2.5"><span className="text-[9px] text-[#89948d]">{filtered.length ? `Mostrando ${((page - 1) * pageSize) + 1}–${Math.min(page * pageSize, filtered.length)} de ${filtered.length}` : "0 resultados"}</span><div className="flex items-center gap-2"><button onClick={() => setPage(Math.max(1, page - 1))} disabled={page <= 1} className="rounded-md border border-[#e5eae6] px-2 py-1 text-[9px] disabled:opacity-35">Anterior</button><span className="min-w-8 text-center text-[9px] font-semibold text-[#637067]">{page} / {pageCount}</span><button onClick={() => setPage(Math.min(pageCount, page + 1))} disabled={page >= pageCount} className="rounded-md border border-[#e5eae6] px-2 py-1 text-[9px] disabled:opacity-35">Siguiente</button></div></div>
    </section>
  </div>;
}
