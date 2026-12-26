import { useEffect, useRef, useState } from "react";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

export default function AuthModal({ open, onClose, apiBase, onSuccess }) {
  const [mode, setMode] = useState("login");
  const [form, setForm] = useState({ name: "", email: "", password: "", confirmPassword: "" });
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  const [fieldErrors, setFieldErrors] = useState({});

  const dialogRef = useRef(null);
  const backdropRef = useRef(null);
  const nameInputRef = useRef(null);
  const emailInputRef = useRef(null);
  const previousFocusRef = useRef(null);
  const pointerDownOnBackdropRef = useRef(false);

  // Save triggering element when opening and restore focus on close
  useEffect(() => {
    if (open) {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setError("");
      setFieldErrors({});
      setShowPassword(false);

      const frame = requestAnimationFrame(() => {
        if (mode === "signup" && nameInputRef.current) {
          nameInputRef.current.focus();
        } else if (emailInputRef.current) {
          emailInputRef.current.focus();
        }
      });
      return () => cancelAnimationFrame(frame);
    }

    const trigger = previousFocusRef.current;
    if (trigger && trigger.isConnected) {
      trigger.focus();
    }
    previousFocusRef.current = null;
  }, [open]);

  // Move focus cleanly to the first input when switching modes while open
  useEffect(() => {
    if (!open) return;
    if (mode === "signup" && nameInputRef.current) {
      nameInputRef.current.focus();
    } else if (mode === "login" && emailInputRef.current) {
      emailInputRef.current.focus();
    }
  }, [mode, open]);

  // Keyboard handling: Escape to close and Tab/Shift+Tab focus trap
  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        if (loading || e.isComposing) return;
        e.preventDefault();
        onClose();
        return;
      }

      if (e.key === "Tab" && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll(FOCUSABLE_SELECTOR)
        ).filter((el) => el instanceof HTMLElement && el.offsetParent !== null);

        if (focusable.length === 0) {
          e.preventDefault();
          return;
        }

        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;

        if (e.shiftKey) {
          if (active === first || !dialogRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialogRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, loading, onClose]);

  if (!open) return null;

  const isSignup = mode === "signup";

  const switchMode = (nextMode) => {
    if (nextMode === mode || loading) return;
    setMode(nextMode);
    setError("");
    setSuccessMsg("");
    setFieldErrors({});
    setShowPassword(false);
    setShowConfirmPassword(false);
  };

  const handleClose = () => {
    if (loading) return;
    setError("");
    setSuccessMsg("");
    setFieldErrors({});
    setShowPassword(false);
    setShowConfirmPassword(false);
    onClose();
  };

  const handleBackdropPointerDown = (e) => {
    pointerDownOnBackdropRef.current = e.target === backdropRef.current;
  };

  const handleBackdropClick = (e) => {
    const shouldClose =
      pointerDownOnBackdropRef.current && e.target === backdropRef.current && !loading;
    pointerDownOnBackdropRef.current = false;
    if (shouldClose) {
      handleClose();
    }
  };

  const validate = () => {
    const next = {};
    if (isSignup && !form.name.trim()) {
      next.name = "Enter your name";
    }
    if (!form.email.trim()) {
      next.email = "Enter your email address";
    } else if (!EMAIL_PATTERN.test(form.email.trim())) {
      next.email = "Enter a valid email address";
    }
    if (!form.password) {
      next.password = "Enter your password";
    } else if (isSignup && form.password.length < 6) {
      next.password = "Use at least 6 characters";
    }
    if (isSignup) {
      if (!form.confirmPassword) {
        next.confirmPassword = "Confirm your password";
      } else if (form.password !== form.confirmPassword) {
        next.confirmPassword = "Passwords do not match";
      }
    }
    setFieldErrors(next);
    return Object.keys(next).length === 0;
  };

  const updateField = (key, value) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (fieldErrors[key]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
    if (error) setError("");
  };

  const submit = async (e) => {
    e.preventDefault();
    if (loading) return;
    setError("");
    setSuccessMsg("");
    if (!validate()) return;

    setLoading(true);
    try {
      const endpoint = isSignup ? "/api/auth/signup" : "/api/auth/login";
      const payload = isSignup
        ? {
            name: form.name.trim(),
            email: form.email.trim().toLowerCase(),
            password: form.password,
          }
        : {
            email: form.email.trim().toLowerCase(),
            password: form.password,
          };
      const res = await fetch(`${apiBase}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Authentication failed");
        return;
      }
      setSuccessMsg(isSignup ? "Account created. Signing you in…" : "Signed in.");
      onSuccess(data.token, data.user);
      setForm({ name: "", email: "", password: "", confirmPassword: "" });
      setFieldErrors({});
      setShowPassword(false);
      setShowConfirmPassword(false);
      setSuccessMsg("");
      onClose();
    } catch {
      setError("Could not reach the server. Check that the backend is running");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      ref={backdropRef}
      onMouseDown={handleBackdropPointerDown}
      onClick={handleBackdropClick}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#060a12]/80 p-4"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
        aria-describedby="auth-modal-desc"
        className="w-full max-w-[420px] rounded-lg border border-white/10 border-t-2 border-t-emerald-600 bg-[#0f1623] text-slate-100"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-6 pt-6 pb-4">
          <div className="min-w-0">
            <p className="text-xs font-medium text-emerald-500 mb-1">Krikbuzz Live</p>
            <h2
              id="auth-modal-title"
              className="text-xl font-semibold tracking-[-0.01em] text-slate-50 leading-6"
            >
              {isSignup ? "Create account" : "Sign in"}
            </h2>
            <p id="auth-modal-desc" className="text-sm text-slate-400 mt-1 leading-5">
              {isSignup
                ? "Set up a fan profile for match chat and predictions"
                : "Join match predictions, leaderboard and live chat"}
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={loading}
            aria-label="Close sign in dialog"
            className="h-8 w-8 shrink-0 rounded-md border border-transparent text-slate-400 hover:bg-white/5 hover:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 transition-colors disabled:opacity-50 flex items-center justify-center"
          >
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              className="h-4 w-4"
              aria-hidden="true"
            >
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>

        {/* Mode switcher */}
        <div
          role="tablist"
          aria-label="Authentication mode"
          className="flex border-b border-white/10 px-6 gap-6"
        >
          <button
            type="button"
            role="tab"
            id="auth-tab-login"
            aria-selected={!isSignup}
            aria-controls="auth-form-panel"
            onClick={() => switchMode("login")}
            disabled={loading}
            className={`relative pb-3 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 focus-visible:rounded-sm disabled:opacity-50 ${
              !isSignup ? "text-slate-50" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Sign in
            {!isSignup && (
              <span
                aria-hidden="true"
                className="absolute inset-x-0 bottom-[-1px] h-[2px] bg-emerald-600"
              />
            )}
          </button>
          <button
            type="button"
            role="tab"
            id="auth-tab-signup"
            aria-selected={isSignup}
            aria-controls="auth-form-panel"
            onClick={() => switchMode("signup")}
            disabled={loading}
            className={`relative pb-3 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 focus-visible:rounded-sm disabled:opacity-50 ${
              isSignup ? "text-slate-50" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Create account
            {isSignup && (
              <span
                aria-hidden="true"
                className="absolute inset-x-0 bottom-[-1px] h-[2px] bg-emerald-600"
              />
            )}
          </button>
        </div>

        {/* Form */}
        <form
          id="auth-form-panel"
          role="tabpanel"
          aria-labelledby={isSignup ? "auth-tab-signup" : "auth-tab-login"}
          onSubmit={submit}
          noValidate
          className="px-6 py-6 space-y-4"
        >
          {isSignup && (
            <div className="space-y-1.5">
              <label
                htmlFor="auth-name"
                className="block text-xs font-medium text-slate-300"
              >
                Full name
              </label>
              <input
                ref={nameInputRef}
                id="auth-name"
                name="name"
                type="text"
                autoComplete="name"
                aria-invalid={Boolean(fieldErrors.name)}
                aria-describedby={fieldErrors.name ? "auth-name-error" : undefined}
                value={form.name}
                onChange={(e) => updateField("name", e.target.value)}
                placeholder="Your name"
                className={`h-10 w-full rounded-md border bg-[#0a0f18] px-3 text-sm text-slate-100 placeholder:text-slate-500 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 ${
                  fieldErrors.name
                    ? "border-red-500/70"
                    : "border-white/10 focus:border-emerald-600"
                }`}
              />
              {fieldErrors.name && (
                <p id="auth-name-error" className="text-xs text-red-400">
                  {fieldErrors.name}
                </p>
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <label
              htmlFor="auth-email"
              className="block text-xs font-medium text-slate-300"
            >
              Email address
            </label>
            <input
              ref={emailInputRef}
              id="auth-email"
              name="email"
              type="email"
              autoComplete="email"
              aria-invalid={Boolean(fieldErrors.email)}
              aria-describedby={fieldErrors.email ? "auth-email-error" : undefined}
              value={form.email}
              onChange={(e) => updateField("email", e.target.value)}
              placeholder="you@example.com"
              className={`h-10 w-full rounded-md border bg-[#0a0f18] px-3 text-sm text-slate-100 placeholder:text-slate-500 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 ${
                fieldErrors.email
                  ? "border-red-500/70"
                  : "border-white/10 focus:border-emerald-600"
              }`}
            />
            {fieldErrors.email && (
              <p id="auth-email-error" className="text-xs text-red-400">
                {fieldErrors.email}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="auth-password"
                className="block text-xs font-medium text-slate-300"
              >
                Password
              </label>
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-controls="auth-password"
                aria-pressed={showPassword}
                className="text-xs font-medium text-slate-400 hover:text-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 rounded-sm px-1 transition-colors"
              >
                {showPassword ? "Hide" : "Show"}
              </button>
            </div>
            <input
              id="auth-password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete={isSignup ? "new-password" : "current-password"}
              minLength={isSignup ? 6 : undefined}
              aria-invalid={Boolean(fieldErrors.password)}
              aria-describedby={fieldErrors.password ? "auth-password-error" : undefined}
              value={form.password}
              onChange={(e) => updateField("password", e.target.value)}
              placeholder={isSignup ? "At least 6 characters" : "Enter your password"}
              className={`h-10 w-full rounded-md border bg-[#0a0f18] px-3 text-sm text-slate-100 placeholder:text-slate-500 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 ${
                fieldErrors.password
                  ? "border-red-500/70"
                  : "border-white/10 focus:border-emerald-600"
              }`}
            />
            {fieldErrors.password && (
              <p id="auth-password-error" className="text-xs text-red-400">
                {fieldErrors.password}
              </p>
            )}
          </div>

          {isSignup && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="auth-confirm-password"
                  className="block text-xs font-medium text-slate-300"
                >
                  Confirm password
                </label>
                <button
                  type="button"
                  onClick={() => setShowConfirmPassword((prev) => !prev)}
                  aria-controls="auth-confirm-password"
                  aria-pressed={showConfirmPassword}
                  className="text-xs font-medium text-slate-400 hover:text-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 rounded-sm px-1 transition-colors"
                >
                  {showConfirmPassword ? "Hide" : "Show"}
                </button>
              </div>
              <input
                id="auth-confirm-password"
                name="confirmPassword"
                type={showConfirmPassword ? "text" : "password"}
                autoComplete="new-password"
                aria-invalid={Boolean(fieldErrors.confirmPassword)}
                aria-describedby={fieldErrors.confirmPassword ? "auth-confirm-error" : undefined}
                value={form.confirmPassword}
                onChange={(e) => updateField("confirmPassword", e.target.value)}
                placeholder="Re-enter your password"
                className={`h-10 w-full rounded-md border bg-[#0a0f18] px-3 text-sm text-slate-100 placeholder:text-slate-500 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 ${
                  fieldErrors.confirmPassword
                    ? "border-red-500/70"
                    : "border-white/10 focus:border-emerald-600"
                }`}
              />
              {fieldErrors.confirmPassword && (
                <p id="auth-confirm-error" className="text-xs text-red-400">
                  {fieldErrors.confirmPassword}
                </p>
              )}
            </div>
          )}

          {successMsg && (
            <div
              role="status"
              aria-live="polite"
              className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300 leading-5"
            >
              {successMsg}
            </div>
          )}

          {error && (
            <div
              role="alert"
              aria-live="assertive"
              className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300 leading-5"
            >
              {error}
            </div>
          )}

          <div className="pt-2">
            <button
              type="submit"
              disabled={loading}
              className="h-10 w-full rounded-md bg-emerald-600 hover:bg-emerald-500 text-sm font-semibold text-white transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0f1623] disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {loading
                ? isSignup
                  ? "Creating account…"
                  : "Signing in…"
                : isSignup
                ? "Create account"
                : "Sign in"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
