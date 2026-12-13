import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
  type ReactNode,
} from "react";

import {
  hardReset,
  NETWORK_ERROR_MESSAGE,
  requestPasswordReset,
  signIn,
  signUp,
} from "../lib/auth-client";
import { DownloadIcon } from "../lib/icons";
import { cn } from "../lib/utils";
import { useInstallApp } from "./install-app";
import { consumeOAuthCallbackError } from "./oauth-callback-error";
import { Turnstile, type TurnstileHandle } from "./turnstile";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

/**
 * The unauthenticated view. Email + password and Google, with sign in / sign up
 * / forgot-password modes. Rendered by the root AuthGate when there's no
 * session; a successful auth action updates the session store, which flips the
 * gate to the editor. The app shell is public (worker/index.ts), so this loads
 * without a session.
 *
 * This screen doubles as the OAuth LOGIN PAGE for MCP clients (ADR 0026): the
 * authorize endpoint redirects a signed-out user here with the OAuth query
 * intact, so after a successful sign-in we hand the browser back to the
 * authorize endpoint (a top-level navigation — the code must reach the
 * client's redirect_uri as a real redirect, which a fetch can't deliver).
 */

/** The OAuth authorize query carried over from /api/auth/mcp/authorize, if
 *  this page load is an OAuth login hop rather than a plain visit. */
function pendingOAuthQuery(): string | null {
  const params = new URLSearchParams(window.location.search);
  const isAuthorize =
    params.has("client_id") &&
    params.has("redirect_uri") &&
    params.has("response_type");
  return isAuthorize ? params.toString() : null;
}

type Mode = "signin" | "signup" | "forgot";

const COPY = {
  signin: {
    title: "Welcome back",
    subtitle: "Sign in to pick up where you left off.",
  },
  signup: {
    title: "Start your outline",
    subtitle: "Notes, tasks, and ideas in one nested list.",
  },
  forgot: {
    title: "Reset your password",
    subtitle: "We'll email you a link to set a new one.",
  },
} satisfies Record<Mode, { title: string; subtitle: string }>;

export function AuthScreen({ returnTo }: { returnTo?: "/redeem" }) {
  const [mode, setMode] = useState<Mode>("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // Signup only: a second field so a mistyped password is caught before an
  // account is created (nobody can recover a password they never meant to set).
  const [confirmPassword, setConfirmPassword] = useState("");
  // Gate the mismatch message so it doesn't fire on the first keystroke — shown
  // once the field has been blurred or a submit was attempted.
  const [confirmTouched, setConfirmTouched] = useState(false);
  const confirmRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  // Non-error status line (e.g. "account created, confirm your email"). Shown
  // where the error would show, in muted styling instead of destructive.
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Forgot-password confirmation. Better Auth answers 200 whether or not the
  // email has an account (non-enumerable), so this is the only success signal.
  const [resetSent, setResetSent] = useState(false);
  // Signup config from the public GET /api/auth-config (#293): whether signup
  // is OPEN (offer the sign-up form) and the PUBLIC Turnstile site key (render
  // the widget). Default to closed until loaded so a paused deploy never
  // flashes a sign-up link the server would refuse.
  const [signupOpen, setSignupOpen] = useState(false);
  // Until the config answers, the footer stays blank rather than briefly
  // saying signups are paused (visible on a slow phone connection).
  const [configLoaded, setConfigLoaded] = useState(false);
  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string | null>(null);
  // The solved Turnstile token, sent in the x-captcha-response header. Cleared
  // on mode switch and on submit failure (tokens are single-use).
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const turnstileRef = useRef<TurnstileHandle>(null);

  const isSignup = mode === "signup";
  const isForgot = mode === "forgot";
  // Only compare once both fields have content, so the message never shows on
  // the very first character typed into the confirm field.
  const passwordsMismatch =
    password.length > 0 &&
    confirmPassword.length > 0 &&
    password !== confirmPassword;
  const showConfirmError = isSignup && confirmTouched && passwordsMismatch;
  // Turnstile guards signup + password reset (never sign-in). Only relevant
  // when the deploy configured a site key.
  const captchaMode = isSignup || isForgot;
  const captchaRequired = captchaMode && turnstileSiteKey !== null;

  // Shared Turnstile plumbing for the two gated submits (signup + forgot):
  // block until solved, ship the token in the header the captcha plugin reads,
  // and re-challenge after a failed attempt (tokens are single-use).
  function captchaBlocked(): boolean {
    if (captchaRequired && !captchaToken) {
      setError("Please complete the verification.");
      return true;
    }
    return false;
  }
  function captchaHeaders(): Record<string, string> | undefined {
    return captchaToken ? { "x-captcha-response": captchaToken } : undefined;
  }
  function resetCaptcha() {
    turnstileRef.current?.reset();
  }

  function switchMode(next: Mode) {
    setMode(next);
    setError(null);
    setNotice(null);
    setResetSent(false);
    setCaptchaToken(null);
    setConfirmPassword("");
    setConfirmTouched(false);
  }

  // A failed Google round trip lands back here with ?error=… — show it where
  // a form error would show. Only a truthy result sets state, so Strict
  // Mode's second effect run (which sees the already-stripped URL) is a no-op.
  useEffect(() => {
    const message = consumeOAuthCallbackError();
    if (message) setError(message);
  }, []);

  // Load the public signup config once. On failure we keep the closed
  // defaults (no sign-up link, no widget) — the safe fallback.
  useEffect(() => {
    let cancelled = false;
    void fetch("/api/auth-config")
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (cfg: { signupOpen?: boolean; turnstileSiteKey?: string } | null) => {
          if (cancelled || !cfg) return;
          setSignupOpen(Boolean(cfg.signupOpen));
          setTurnstileSiteKey(cfg.turnstileSiteKey ?? null);
        },
      )
      .catch(() => {})
      .then(() => {
        if (!cancelled) setConfigLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function onGoogle() {
    setError(null);
    setBusy(true);
    const oauthQuery = pendingOAuthQuery();
    try {
      // The client navigates to Google on success (top-level), so the whole
      // flow is navigation-based: the OAuth callback's redirect is a fresh
      // page load, which is the hardReset teardown by construction. On an
      // MCP OAuth hop, the callbackURL IS the authorize resume — the same
      // top-level navigation the email path does by hand below.
      const res = await signIn.social({
        provider: "google",
        callbackURL: oauthQuery
          ? `/api/auth/mcp/authorize?${oauthQuery}`
          : window.location.href,
        // Land failures back on this screen (keeps any OAuth query intact).
        errorCallbackURL: window.location.href,
      });
      if (res.error) {
        setError(res.error.message ?? "Couldn't start Google sign-in.");
        setBusy(false);
      }
      // No error: the page is navigating away — keep `busy` true.
    } catch {
      setError(NETWORK_ERROR_MESSAGE);
      setBusy(false);
    }
  }

  async function onForgot() {
    setError(null);
    if (captchaBlocked()) return;
    setBusy(true);
    try {
      // The emailed link round-trips through /api/auth/reset-password/:token,
      // which validates and redirects to this page with ?token= (or ?error=).
      const headers = captchaHeaders();
      const res = await requestPasswordReset({
        email,
        redirectTo: `${window.location.origin}/reset-password`,
        fetchOptions: headers ? { headers } : undefined,
      });
      if (res.error) {
        setError(res.error.message ?? "Something went wrong. Try again.");
        resetCaptcha();
      } else {
        setResetSent(true);
      }
    } catch {
      setError(NETWORK_ERROR_MESSAGE);
      resetCaptcha();
    }
    setBusy(false);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (isForgot) {
      await onForgot();
      return;
    }
    setError(null);
    setNotice(null);
    // Signup: block a mismatched confirmation before we hit the network. The
    // field-level message (below the input) carries the explanation, so this
    // only flips it on and moves focus there.
    if (isSignup && password !== confirmPassword) {
      setConfirmTouched(true);
      confirmRef.current?.focus();
      return;
    }
    // Signup is Turnstile-gated when a site key is configured; sign-in never is
    // (captchaRequired is false outside signup/forgot by construction).
    if (captchaBlocked()) return;
    setBusy(true);
    const oauthQuery = pendingOAuthQuery();
    // Resume the OAuth flow with a TOP-LEVEL navigation once a session exists.
    // Keeps `busy` true — the page is navigating away.
    const resumeAuthorize = () => {
      window.location.assign(`/api/auth/mcp/authorize?${oauthQuery}`);
    };
    // try/catch (not try/finally): the catch is total and never re-throws, so
    // `setBusy(false)` always runs after the block -- equivalent to a finally,
    // but React Compiler can't yet lower a TryStatement with a finalizer, so a
    // finally here opts the whole component out of compilation.
    try {
      // disableSignal: every success branch below leaves via a top-level
      // navigation, but Better Auth otherwise fires its session signal ~10ms
      // after resolve — the /get-session refetch can flip the AuthGate and
      // mount the whole editor (collections, /api/sync socket) against the
      // previous occupant's still-live singletons before the navigation
      // commits. Errors never fire the signal, so that path is unaffected.
      //
      // On signup a Turnstile token (when configured) rides in the
      // x-captcha-response header the captcha plugin reads. Sign-in is never
      // captcha-gated and its token is always null (cleared on mode switch),
      // so it carries no header.
      const headers = captchaHeaders();
      const fetchOptions = headers
        ? { disableSignal: true, headers }
        : { disableSignal: true };
      const res = isSignup
        ? await signUp.email({
            name: name.trim() || email.split("@")[0] || email,
            email,
            password,
            callbackURL: returnTo,
            fetchOptions,
          })
        : await signIn.email({
            email,
            password,
            callbackURL: returnTo,
            fetchOptions,
          });
      // A real credential/validation failure (>= 400) shows the error; on an
      // OAuth hop anything else (success, or the mcp plugin's after-hook 302
      // that fetch couldn't follow cross-origin) means the session was set —
      // resume the authorize flow.
      if (res.error && (res.error.status ?? 500) >= 400) {
        if (!isSignup && res.error.code === "EMAIL_NOT_VERIFIED") {
          // Unverified sign-in with the CORRECT password: the server just
          // auto-resent the confirmation link (emailVerification.sendOnSignIn,
          // worker/auth.ts) — say so instead of surfacing the raw error.
          setNotice(
            "Your email isn't confirmed yet. We just sent you a fresh confirmation link — check your inbox, then sign in.",
          );
        } else {
          setError(res.error.message ?? "Something went wrong. Try again.");
        }
        // A spent/failed Turnstile token can't be reused — re-challenge.
        if (isSignup) resetCaptcha();
      } else if (isSignup && res.data?.token === null) {
        // Signup succeeded but created NO session (token null =
        // requireEmailVerification is on): the account exists, the
        // verification email is out, and hard-navigating would just dump the
        // user on a bare sign-in form with no explanation. Stay put — which
        // also keeps any MCP OAuth query in the URL intact, so after
        // confirming, the normal sign-in path resumes the authorize flow —
        // flip to sign-in mode with the email prefilled, and say what to do
        // next. Guarded on token === null specifically so that if
        // verification is ever turned off (token present), the success
        // branches below keep working unchanged.
        switchMode("signin");
        setNotice(
          "Account created. Check your inbox to confirm your email, then sign in.",
        );
      } else if (oauthQuery) {
        resumeAuthorize();
        return;
      } else {
        // Hard-navigate on success (hardReset's doc has the full why). This
        // covers what the sign-out reload can't: a session that EXPIRES flips
        // the gate here with no reload, and signing in as a different user
        // would leak the prior account's data. Sign-IN keeps the current URL
        // (a shared /$nodeId deep link, or your own spot after expiry — a
        // foreign id degrades to the missing-node view); sign-UP resets to "/"
        // (a brand-new outline has no nodes, the welcome seed beats a
        // guaranteed-missing node). The gift page instead keeps its fixed
        // /redeem destination. Keeps `busy` true while navigating away.
        hardReset(returnTo ?? (isSignup ? "/" : window.location.href));
        return;
      }
    } catch {
      if (oauthQuery) {
        // The after-hook redirect can throw inside fetch (mixed content /
        // CORS) even though sign-in itself succeeded and set the session
        // cookie. Resuming authorize is correct either way: with a session it
        // completes; without one it just lands back on this login screen.
        resumeAuthorize();
        return;
      }
      setError(NETWORK_ERROR_MESSAGE);
    }
    setBusy(false);
  }

  // --- Pieces of the form -------------------------------------------------

  const copy = returnTo
    ? {
        title: "Sign in to claim your gift",
        subtitle: isSignup
          ? "Create an account, then the gift is yours."
          : COPY[mode].subtitle,
      }
    : COPY[mode];
  const Heading = returnTo ? "h2" : "h1";
  // Google is offered for sign-in always (existing accounts) and for sign-up
  // only while signup is open; never on the forgot-password form.
  const showGoogle = mode === "signin" || (isSignup && signupOpen);
  const submitLabel = busy
    ? isForgot
      ? "Sending…"
      : isSignup
        ? "Creating account…"
        : "Signing in…"
    : isForgot
      ? "Send reset link"
      : isSignup
        ? "Sign up"
        : "Sign in";

  const fields: FieldSpec[] = [
    ...(isSignup
      ? [
          {
            label: "Name",
            hint: "Optional",
            input: {
              type: "text",
              autoComplete: "name",
              autoCapitalize: "words",
              placeholder: "Ada Lovelace",
              value: name,
              onChange: (e) => setName(e.target.value),
            },
          } satisfies FieldSpec,
        ]
      : []),
    {
      label: "Email",
      input: {
        type: "email",
        autoComplete: "email",
        // Phone keyboards would capitalise and "correct" the address.
        autoCapitalize: "none",
        autoCorrect: "off",
        spellCheck: false,
        placeholder: "you@example.com",
        required: true,
        value: email,
        onChange: (e) => setEmail(e.target.value),
      },
    },
    ...(isForgot
      ? []
      : [
          {
            label: "Password",
            action:
              mode === "signin" ? (
                <TextButton onClick={() => switchMode("forgot")}>
                  Forgot?
                </TextButton>
              ) : undefined,
            input: {
              type: "password",
              autoComplete: isSignup ? "new-password" : "current-password",
              placeholder: isSignup ? "At least 8 characters" : undefined,
              required: true,
              minLength: 8,
              value: password,
              onChange: (e) => setPassword(e.target.value),
            },
          } satisfies FieldSpec,
        ]),
    ...(isSignup
      ? [
          {
            label: "Confirm password",
            error: showConfirmError ? "Passwords don't match." : undefined,
            input: {
              ref: confirmRef,
              type: "password",
              autoComplete: "new-password",
              required: true,
              minLength: 8,
              "aria-invalid": showConfirmError || undefined,
              value: confirmPassword,
              onChange: (e) => setConfirmPassword(e.target.value),
              onBlur: () => setConfirmTouched(true),
            },
          } satisfies FieldSpec,
        ]
      : []),
  ];

  const status = (
    <>
      {captchaRequired && turnstileSiteKey && (
        <Turnstile
          ref={turnstileRef}
          siteKey={turnstileSiteKey}
          onToken={setCaptchaToken}
        />
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}
    </>
  );

  const submit = (
    <Button
      type="submit"
      size="lg"
      className="w-full pointer-coarse:h-11"
      disabled={busy}
    >
      {submitLabel}
    </Button>
  );

  const google = showGoogle && (
    <Button
      type="button"
      variant="outline"
      size="lg"
      className="w-full gap-2.5 pointer-coarse:h-11"
      disabled={busy}
      onClick={onGoogle}
    >
      <GoogleMark />
      Continue with Google
    </Button>
  );

  const terms = isSignup && (
    <p className="text-xs leading-relaxed text-muted-foreground">
      By signing up you agree to our{" "}
      <a
        href="/terms"
        className="underline underline-offset-4 hover:text-foreground"
      >
        Terms
      </a>{" "}
      and{" "}
      <a
        href="/privacy"
        className="underline underline-offset-4 hover:text-foreground"
      >
        Privacy Policy
      </a>
      .
    </p>
  );

  const switcher = (
    <p className="text-sm text-muted-foreground">
      {isForgot ? (
        <>
          Remembered it?{" "}
          <TextButton strong onClick={() => switchMode("signin")}>
            Back to sign in
          </TextButton>
        </>
      ) : isSignup ? (
        <>
          Already have an account?{" "}
          <TextButton strong onClick={() => switchMode("signin")}>
            Sign in
          </TextButton>
        </>
      ) : signupOpen ? (
        <>
          New to Dotflowy?{" "}
          <TextButton strong onClick={() => switchMode("signup")}>
            Sign up
          </TextButton>
        </>
      ) : configLoaded ? (
        "New accounts are paused for now."
      ) : (
        // Hold the line's height so the card doesn't jump when it fills in.
        <span aria-hidden="true">&nbsp;</span>
      )}
    </p>
  );

  const resetSentMessage = (
    <p role="status" className="text-sm leading-relaxed text-muted-foreground">
      If an account exists for{" "}
      <strong className="text-foreground">{email}</strong>, a reset link is on
      its way. Check your inbox.
    </p>
  );

  const parts: AuthParts = {
    returnTo,
    Heading,
    copy,
    fields,
    status,
    submit,
    google,
    terms,
    switcher,
    resetSent: isForgot && resetSent ? resetSentMessage : null,
    onSubmit,
  };

  return <AuthLayout {...parts} />;
}

// --- Building blocks ---------------------------------------------------------

interface FieldSpec {
  label: string;
  hint?: string;
  action?: ReactNode;
  error?: string;
  input: ComponentProps<"input">;
}

interface AuthParts {
  returnTo?: "/redeem";
  Heading: "h1" | "h2";
  copy: { title: string; subtitle: string };
  fields: FieldSpec[];
  status: ReactNode;
  submit: ReactNode;
  google: ReactNode;
  terms: ReactNode;
  switcher: ReactNode;
  resetSent: ReactNode;
  onSubmit: (e: FormEvent) => void;
}

function TextButton({
  strong,
  className,
  ...props
}: ComponentProps<"button"> & { strong?: boolean }) {
  return (
    <button
      type="button"
      className={cn(
        "touch-manipulation rounded-sm underline-offset-4 outline-none select-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 active:opacity-60",
        // Touch: a 44px-tall hit box (ADR 0029) without shifting the text.
        "pointer-coarse:-mx-1 pointer-coarse:-my-3 pointer-coarse:px-1 pointer-coarse:py-3",
        strong
          ? "font-medium text-foreground"
          : "text-muted-foreground hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

/** The Dotflowy mark: the bullet dot inside its zoom-ring halo (public/icon.svg). */
function DotMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 128 128" aria-hidden="true" className={className}>
      <circle cx="64" cy="64" r="64" fill="currentColor" opacity="0.08" />
      <circle cx="64" cy="64" r="25" fill="currentColor" />
    </svg>
  );
}

/** Google's four-colour "G", as its sign-in branding guidelines ask. */
function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" className="size-4">
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"
      />
    </svg>
  );
}

/** Label-above-input field. */
function StackedField({ field }: { field: FieldSpec }) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-sm font-medium">
          {field.label}{" "}
          {field.hint && (
            <span className="ml-1.5 font-normal text-muted-foreground">
              {field.hint}
            </span>
          )}
        </label>
        {field.action && <span className="text-sm">{field.action}</span>}
      </div>
      <Input
        id={id}
        className="h-10 bg-background px-3 dark:bg-input/30 pointer-coarse:h-11"
        aria-describedby={field.error ? errorId : undefined}
        {...field.input}
      />
      {field.error && (
        <p id={errorId} className="text-sm text-destructive">
          {field.error}
        </p>
      )}
    </div>
  );
}

function OrDivider({ label = "or" }: { label?: string }) {
  return (
    <div className="flex items-center gap-3" role="separator">
      <div className="h-px flex-1 bg-border" />
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="h-px flex-1 bg-border" />
    </div>
  );
}

/** The form: Google first, then email. */
function StackedForm(p: AuthParts) {
  if (p.resetSent) return <>{p.resetSent}</>;
  return (
    <div className="flex flex-col gap-5">
      {p.google && (
        <>
          {p.google}
          <OrDivider label="or with email" />
        </>
      )}
      <form onSubmit={p.onSubmit} className="flex flex-col gap-4">
        {p.fields.map((f) => (
          <StackedField key={f.label} field={f} />
        ))}
        {p.status}
        <div className="pt-1">{p.submit}</div>
        {p.terms}
      </form>
    </div>
  );
}

// --- Layout: a quiet centred card -------------------------------------------

function AuthLayout(p: AuthParts) {
  const install = useInstallApp();
  const card = (
    <div className="w-full max-w-[400px]">
      <div className="mb-8 flex flex-col items-center text-center">
        {!p.returnTo && <DotMark className="mb-5 size-12 text-foreground" />}
        <p.Heading className="text-2xl font-semibold tracking-tight text-balance">
          {p.copy.title}
        </p.Heading>
        <p className="mt-2 text-sm text-muted-foreground">{p.copy.subtitle}</p>
      </div>
      {/* Phones drop the card chrome: Turnstile needs 300px and native sign-in
          screens run edge to edge. The card returns from the sm breakpoint. */}
      <div className="sm:rounded-2xl sm:border sm:bg-card sm:p-7 sm:shadow-[0_1px_2px_rgb(0_0_0/0.04),0_8px_24px_-12px_rgb(0_0_0/0.12)]">
        <StackedForm {...p} />
      </div>
      <div className="mt-8 text-center sm:mt-6">{p.switcher}</div>
    </div>
  );
  if (p.returnTo)
    return (
      <section className="flex justify-center [-webkit-tap-highlight-color:transparent]">
        {card}
      </section>
    );
  return (
    <main className="flex min-h-svh flex-col items-center justify-center bg-background px-5 py-12 [-webkit-tap-highlight-color:transparent]">
      {card}
      {install && !pendingOAuthQuery() && (
        <Button
          variant="ghost"
          className="mt-4 min-h-11"
          onClick={install.prompt ?? install.open}
        >
          <DownloadIcon data-icon="inline-start" />
          Install Dotflowy
        </Button>
      )}
    </main>
  );
}
