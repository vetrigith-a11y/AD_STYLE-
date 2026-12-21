const SECRET_ENV_KEYS = [
  "MONGODB_URI",
  "JWT_SECRET",
  "TAILSCALE_AUTH_KEY",
  "SQL_PASSWORD",
  "WEB_SQL_PASSWORD",
  "ADMIN_AUTH_SQL_PASSWORD",
  "COMMERCE_SQL_PASSWORD",
  "RAZORPAY_KEY_SECRET",
  "RAZORPAY_WEBHOOK_SECRET",
  "GOOGLE_VISION_API_KEY",
];

/**
 * Redacts credentials, known secret env values, private key blocks, and URI passwords
 * before printing startup error diagnostics to Railway logs.
 */
export function sanitizeLogText(value, envSource = process.env) {
  let text = String(value ?? "");
  for (const key of SECRET_ENV_KEYS) {
    const secret = envSource?.[key];
    if (secret && secret.length >= 4) {
      text = text.split(secret).join("[redacted]");
    }
  }
  text = text.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi, "[redacted-private-key]");
  text = text.replace(/((?:mongodb(?:\+srv)?|mssql|postgres(?:ql)?|redis):\/\/[^:/\s]+:)[^@\s]+(@)/gi, "$1[redacted]$2");
  text = text.replace(/tskey-[A-Za-z0-9_-]+/g, "[redacted-tailscale-key]");
  text = text.replace(/\b(password|passwd|pwd|secret|token|auth[_-]?key)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]");
  return text.slice(0, 2000);
}

export function attachStartupStage(error, stage) {
  if (error && typeof error === "object" && !error.startupStage) {
    error.startupStage = stage;
  }
  return error;
}

export function formatStartupError(error, {
  fallbackStage = "unknown",
  envSource = process.env,
  depth = 0,
} = {}) {
  const details = {
    stage: error?.startupStage || fallbackStage,
    name: error?.name || "Error",
    code: error?.code || undefined,
    message: sanitizeLogText(error?.message || "No error message provided.", envSource),
  };

  if (Array.isArray(error?.errors) && error.errors.length && depth < 2) {
    details.errors = error.errors.slice(0, 5).map((nested) => formatStartupError(nested, {
      fallbackStage: details.stage,
      envSource,
      depth: depth + 1,
    }));
  }

  if (error?.cause && depth < 2) {
    details.cause = formatStartupError(error.cause, {
      fallbackStage: details.stage,
      envSource,
      depth: depth + 1,
    });
  }

  const isStaging = String(envSource?.RAILWAY_ENVIRONMENT_NAME || "").toLowerCase() === "staging";
  const allowStack = envSource?.NODE_ENV !== "production" || isStaging || envSource?.STARTUP_DEBUG === "true";
  if (allowStack && depth === 0 && typeof error?.stack === "string") {
    details.stack = sanitizeLogText(error.stack, envSource);
  }

  return details;
}
