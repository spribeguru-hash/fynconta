"use client";

import { FormEvent, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { ArrowRight, LockKeyhole, Mail, ShieldCheck } from "lucide-react";

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(""); setBusy(true);
    try {
      const response = await fetch(`/api/auth/${mode}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? "No se pudo iniciar sesión.");
      router.push("/");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "No se pudo conectar."); }
    finally { setBusy(false); }
  }

  return <main className="dark-theme grid min-h-screen place-items-center px-4 py-8 sm:px-6 lg:py-12">
    <section className="grid w-full max-w-5xl overflow-hidden rounded-[28px] border border-white/[0.08] bg-surface/95 shadow-[0_32px_100px_rgba(0,0,0,.45)] lg:grid-cols-[minmax(0,1fr)_440px]">
      <div className="relative hidden min-h-[600px] flex-col justify-between overflow-hidden border-r border-white/[0.08] bg-sidebar p-10 lg:flex">
        <div className="pointer-events-none absolute -right-24 top-20 size-80 rounded-full bg-accent/10 blur-3xl" />
        <div className="relative flex items-center gap-3">
          <Image src="/brand/fynconta-mark.png" alt="" width={44} height={44} className="size-11 rounded-xl object-cover" />
          <div><div className="text-xl font-extrabold tracking-[-.05em] text-foreground">fynconta</div><div className="text-[10px] font-semibold uppercase tracking-[.16em] text-dim">Finanzas claras</div></div>
        </div>
        <div className="relative max-w-md py-12">
          <div className="mb-8 grid size-52 place-items-center overflow-hidden rounded-3xl border border-white/[0.10] bg-[#061a35] p-3 shadow-2xl shadow-black/30"><Image src="/brand/andres-solis-contador.jpeg" alt="Andrés Solís Romero, contador público" width={450} height={450} className="size-full rounded-2xl object-contain" priority /></div>
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-accent/20 bg-accent/10 px-3 py-1.5 text-[10px] font-bold uppercase tracking-[.13em] text-accent"><span className="size-1.5 rounded-full bg-accent"/>Control financiero, sin fricción</div>
          <h1 className="text-4xl font-semibold leading-[1.12] tracking-[-.05em] text-foreground">Tus extractos, <span className="text-accent">claros y listos.</span></h1>
          <p className="mt-4 max-w-sm text-sm leading-6 text-muted">Extrae movimientos bancarios, revisa su clasificación y prepara tus asientos contables desde un solo espacio.</p>
          <div className="mt-8 grid grid-cols-3 gap-2">
            {["PDF bancarios", "Revisión PUC", "Excel contable"].map((item) => <div key={item} className="rounded-xl border border-white/[0.08] bg-raised px-3 py-3 text-center text-[10px] font-semibold text-muted">{item}</div>)}
          </div>
        </div>
        <div className="relative flex items-center gap-2 text-[11px] text-dim"><ShieldCheck size={14} className="text-accent"/>Espacio privado para tus extractos y registros.</div>
      </div>

      <div className="flex items-center justify-center p-6 sm:p-10 lg:p-11">
        <div className="w-full max-w-[360px]">
          <div className="flex items-center gap-3 lg:hidden">
            <Image src="/brand/fynconta-mark.png" alt="FynConta" width={40} height={40} className="size-10 rounded-xl object-cover" />
            <div><div className="text-lg font-extrabold tracking-[-.05em] text-foreground">fynconta</div><div className="text-[9px] font-semibold uppercase tracking-[.16em] text-dim">Finanzas claras</div></div>
          </div>
          <div className="mt-8 lg:mt-0">
            <p className="mb-2 text-[10px] font-bold uppercase tracking-[.16em] text-accent">Área segura</p>
            <h2 className="text-2xl font-bold tracking-[-.04em] text-foreground">{mode === "login" ? "Bienvenido" : "Crea tu cuenta"}</h2>
            <p className="mt-2 text-sm leading-6 text-muted">{mode === "login" ? "Ingresa para consultar y extraer tus extractos bancarios." : "Crea tu espacio privado para procesar extractos bancarios."}</p>
          </div>
          <form onSubmit={submit} className="mt-7 space-y-4">
            <label className="block"><span className="mb-1.5 block text-xs font-semibold text-muted">Correo electrónico</span>
              <span className="flex h-12 items-center gap-3 rounded-xl border border-white/[0.10] bg-input px-3.5 transition focus-within:border-accent/70 focus-within:ring-3 focus-within:ring-accent/10"><Mail size={16} className="text-dim"/><input required type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="tu@empresa.com" className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-dim" /></span>
            </label>
            <label className="block"><span className="mb-1.5 block text-xs font-semibold text-muted">Contraseña</span>
              <span className="flex h-12 items-center gap-3 rounded-xl border border-white/[0.10] bg-input px-3.5 transition focus-within:border-accent/70 focus-within:ring-3 focus-within:ring-accent/10"><LockKeyhole size={16} className="text-dim"/><input required minLength={mode === "register" ? 10 : 1} maxLength={128} type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} placeholder={mode === "register" ? "Mínimo 10 caracteres" : "Tu contraseña"} className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-dim" /></span>
            </label>
            {error && <div role="alert" className="rounded-xl border border-red-900/70 bg-red-950/40 px-3.5 py-3 text-xs leading-5 text-red-300">{error}</div>}
            <button disabled={busy} className="flex h-12 w-full items-center justify-center gap-2 rounded-xl app-button-primary text-sm disabled:cursor-wait disabled:opacity-60">
              {busy ? "Un momento…" : mode === "login" ? "Iniciar sesión" : "Crear cuenta"}{!busy && <ArrowRight size={16}/>}
            </button>
          </form>
          <div className="mt-5 text-center text-xs text-muted">{mode === "login" ? "¿Primera vez en FynConta?" : "¿Ya tienes una cuenta?"} <button onClick={() => { setMode(mode === "login" ? "register" : "login"); setError(""); }} className="ml-1 font-bold text-accent hover:text-accent hover:underline">{mode === "login" ? "Crear cuenta" : "Iniciar sesión"}</button></div>
          <div className="mt-7 flex items-start gap-2.5 rounded-xl border border-white/[0.08] bg-raised p-3.5 text-[11px] leading-5 text-muted"><ShieldCheck size={15} className="mt-0.5 shrink-0 text-accent"/>Sin verificación por código o enlace. Cada cuenta tiene su propio espacio de datos.</div>
        </div>
      </div>
    </section>
  </main>;
}
