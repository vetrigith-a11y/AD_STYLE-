import { motion } from "framer-motion";
import { Eye, EyeOff, Lock, User } from "lucide-react";
import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import Background from "../components/layout/Background.jsx";
import { Button, Field, Input } from "../components/ui/primitives.jsx";
import { useAuth } from "../lib/auth.jsx";

export default function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event) => {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      await login(email.trim(), password);
      navigate(location.state?.from || "/", { replace: true });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-dvh place-items-center px-4 py-10">
      <Background />
      <motion.div initial={{ opacity: 0, y: 24, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }} className="glass-strong sheen w-full max-w-md rounded-[32px] p-7 sm:p-10">
        <div className="mb-8 text-center">
          <span className="mx-auto mb-5 grid size-16 place-items-center rounded-3xl bg-gradient-to-br from-[#2a241f] to-[#141110] ring-1 ring-white/15 shadow-glow">
            <span className="font-display text-2xl font-semibold text-gradient">AD</span>
          </span>
          <h1 className="font-display text-3xl font-semibold tracking-[0.14em] text-ink">AD STYLE</h1>
          <p className="mt-1 text-[11px] font-medium tracking-[0.32em] text-accent-2/80 uppercase">Admin Studio</p>
          <p className="mt-5 text-sm text-ink-2">Sign in to manage your store.</p>
        </div>
        <form onSubmit={submit} className="space-y-4" noValidate>
          <Field label="Username">
            <div className="relative">
              <User className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
              <Input type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={email} onChange={(event) => setEmail(event.target.value)} className="h-12 pl-10" placeholder="Username or email" autoFocus />
            </div>
          </Field>
          <Field label="Password">
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
              <Input type={show ? "text" : "password"} autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} className="h-12 pl-10 pr-11" placeholder="Password" />
              <button type="button" onClick={() => setShow((value) => !value)} className="absolute right-2 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-lg text-ink-3 hover:text-ink" aria-label={show ? "Hide password" : "Show password"}>
                {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
          </Field>
          {error && (
            <motion.p initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} className="rounded-xl bg-bad/10 px-3 py-2 text-sm text-[#ff9292] ring-1 ring-bad/25" role="alert">
              {error}
            </motion.p>
          )}
          <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy} disabled={!email || !password}>
            Sign in
          </Button>
        </form>
        <p className="mt-6 text-center text-[11px] leading-relaxed text-ink-3">Admin accounts are created by the store owner. Forgot your password? Ask the owner to reset it.</p>
      </motion.div>
    </div>
  );
}
