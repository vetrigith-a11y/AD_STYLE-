import { readFileSync } from "node:fs";
import tls from "node:tls";

const CERT_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/;
const PRIVATE_KEY_MARKER = /PRIVATE KEY/i;

function normalizePem(raw) {
  return String(raw || "").trim().replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n").replace(/\r\n/g, "\n");
}

function validatePublicCaPem(pem, sourceName) {
  if (PRIVATE_KEY_MARKER.test(pem)) {
    throw new Error(`${sourceName} must contain only public CA certificate(s), never a private key.`);
  }
  if (!CERT_BLOCK.test(pem)) {
    throw new Error(`${sourceName} does not contain a valid PEM certificate block.`);
  }
  return pem;
}

/**
 * Loads an optional public Root CA certificate bundle from SQL_CA_CERT_PEM or SQL_CA_CERT_PATH.
 * Returns null when neither is configured (Node.js default trust store and NODE_EXTRA_CA_CERTS remain active).
 */
export function loadSqlCaPem(source = process.env) {
  const inlinePem = String(source.SQL_CA_CERT_PEM || "").trim();
  const certPath = String(source.SQL_CA_CERT_PATH || "").trim();
  if (inlinePem) {
    return validatePublicCaPem(normalizePem(inlinePem), "SQL_CA_CERT_PEM");
  }
  if (certPath) {
    const content = readFileSync(certPath, "utf8");
    return validatePublicCaPem(normalizePem(content), "SQL_CA_CERT_PATH");
  }
  return null;
}

/**
 * Merges a configured public Root CA certificate with Node's default root CAs on tedious options.
 * Never disables certificate validation or modifies rejectUnauthorized/trustServerCertificate.
 */
export function applySqlCa(config, source = process.env) {
  const caPem = loadSqlCaPem(source);
  if (!caPem) return config;
  const existing = config.options?.cryptoCredentialsDetails || {};
  const existingCa = existing.ca
    ? (Array.isArray(existing.ca) ? existing.ca : [existing.ca])
    : [...tls.rootCertificates];
  config.options = {
    ...config.options,
    cryptoCredentialsDetails: {
      ...existing,
      ca: [...existingCa, caPem],
    },
  };
  return config;
}
