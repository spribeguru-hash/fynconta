"use client";

import { FormEvent, useState } from "react";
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

  return <main className="grid min-h-screen place-items-center bg-[#f5f7f5] px-4 py-10">
    <section className="w-full max-w-[430px] rounded-3xl border border-[#e6ebe7] bg-white p-6 shadow-[0_16px_50px_rgba(25,50,35,.07)] sm:p-9">
      <div className="flex items-center gap-3">
        <div className="grid size-11 place-items-center rounded-2xl bg-[#176b50] text-lg font-extrabold text-white">F</div>
        <div><div className="text-xl font-extrabold tracking-[-.05em]">fynconta</div><div className="text-[10px] font-semibold uppercase tracking-[.16em] text-[#89958d]">Conciliación financiera</div></div>
      </div>
      <div className="mt-9">
        <h1 className="text-2xl font-bold tracking-[-.04em] text-[#17251f]">{mode === "login" ? "Bienvenido" : "Crea tu cuenta"}</h1>
        <p className="mt-2 text-sm leading-6 text-[#78847d]">{mode === "login" ? "Ingresa para consultar y extraer tus extractos bancarios." : "Crea tu espacio privado para procesar extractos bancarios."}</p>
      </div>
      <form onSubmit={submit} className="mt-7 space-y-4">
        <label className="block"><span className="mb-1.5 block text-xs font-semibold text-[#435148]">Correo electrónico</span>
          <span className="flex h-12 items-center gap-3 rounded-xl border border-[#e2e9e4] px-3.5 focus-within:border-[#7ab49a] focus-within:ring-3 focus-within:ring-[#176b50]/10"><Mail size={16} className="text-[#8a968e]"/><input required type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="tu@empresa.com" className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-[#abb4ae]" /></span>
        </label>
        <label className="block"><span className="mb-1.5 block text-xs font-semibold text-[#435148]">Contraseña</span>
          <span className="flex h-12 items-center gap-3 rounded-xl border border-[#e2e9e4] px-3.5 focus-within:border-[#7ab49a] focus-within:ring-3 focus-within:ring-[#176b50]/10"><LockKeyhole size={16} className="text-[#8a968e]"/><input required minLength={mode === "register" ? 10 : 1} maxLength={128} type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} placeholder={mode === "register" ? "Mínimo 10 caracteres" : "Tu contraseña"} className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-[#abb4ae]" /></span>
        </label>
        {error && <div role="alert" className="rounded-xl border border-red-100 bg-red-50 px-3.5 py-3 text-xs leading-5 text-red-700">{error}</div>}
        <button disabled={busy} className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#176b50] text-sm font-semibold text-white transition hover:bg-[#12583f] disabled:cursor-wait disabled:opacity-60">
          {busy ? "Un momento…" : mode === "login" ? "Iniciar sesión" : "Crear cuenta"}{!busy && <ArrowRight size={16}/>}
        </button>
      </form>
      <div className="mt-5 text-center text-xs text-[#78847d]">{mode === "login" ? "¿Primera vez en FynConta?" : "¿Ya tienes una cuenta?"} <button onClick={() => { setMode(mode === "login" ? "register" : "login"); setError(""); }} className="ml-1 font-bold text-[#176b50] hover:underline">{mode === "login" ? "Crear cuenta" : "Iniciar sesión"}</button></div>
      <div className="mt-7 flex items-start gap-2.5 rounded-xl bg-[#f7faf8] p-3.5 text-[11px] leading-5 text-[#7c8981]"><ShieldCheck size={15} className="mt-0.5 shrink-0 text-[#176b50]"/>Sin verificación por código o enlace. Cada cuenta tiene su propio espacio de datos.</div>
    </section>
  </main>;
}
