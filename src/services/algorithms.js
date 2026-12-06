import { createPrivateKey, generateKeyPairSync, sign, verify, X509Certificate } from 'node:crypto';

/**
 * Signature algorithms Free2PA can sign and verify with.
 *
 * ES256 is classical ECDSA P-256 (not quantum-resistant).
 * ML-DSA (FIPS 204) is NIST's post-quantum signature standard.
 * Node.js exposes ML-DSA from v24.7 (OpenSSL 3.5+); generating ML-DSA
 * certificates also needs an OpenSSL 3.5+ command-line tool.
 */
export const SIGNATURE_ALGORITHMS = Object.freeze({
  'ES256': {
    postQuantum: false,
    keyType: 'ec',
    namedCurve: 'prime256v1',
    digest: 'sha256',
    opensslArgs: ['-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-256'],
  },
  'ML-DSA-44': { postQuantum: true, keyType: 'ml-dsa-44', digest: null, opensslArgs: ['-algorithm', 'ML-DSA-44'] },
  'ML-DSA-65': { postQuantum: true, keyType: 'ml-dsa-65', digest: null, opensslArgs: ['-algorithm', 'ML-DSA-65'] },
  'ML-DSA-87': { postQuantum: true, keyType: 'ml-dsa-87', digest: null, opensslArgs: ['-algorithm', 'ML-DSA-87'] },
});

const ALGORITHM_ORDER = Object.keys(SIGNATURE_ALGORITHMS);

/** Named key profiles accepted by keygen (`--alg`). */
export const KEY_PROFILES = Object.freeze({
  'hybrid':    ['ES256', 'ML-DSA-65'],
  'es256':     ['ES256'],
  'ml-dsa-44': ['ML-DSA-44'],
  'ml-dsa-65': ['ML-DSA-65'],
  'ml-dsa-87': ['ML-DSA-87'],
});

export const DEFAULT_KEY_PROFILE = 'hybrid';

export function isPostQuantum(alg) {
  return SIGNATURE_ALGORITHMS[alg]?.postQuantum === true;
}

/** Sort algorithm names into Free2PA's canonical order (classical first). */
export function sortAlgorithms(algs) {
  return [...algs].sort((a, b) => ALGORITHM_ORDER.indexOf(a) - ALGORITHM_ORDER.indexOf(b));
}

/**
 * Resolve a user-supplied algorithm selection into algorithm names.
 * Accepts a key profile ("hybrid", "es256", "ml-dsa-65"), "both", an
 * algorithm name ("ML-DSA-65"), or a comma-separated list / array of those.
 */
export function resolveAlgorithms(selection) {
  if (selection == null || selection === '') return null;
  const parts = Array.isArray(selection) ? selection : String(selection).split(',');
  const algs = new Set();
  for (const raw of parts) {
    const value = String(raw).trim();
    if (!value) continue;
    const profile = KEY_PROFILES[value.toLowerCase()] ?? (value.toLowerCase() === 'both' ? KEY_PROFILES.hybrid : null);
    if (profile) {
      profile.forEach((alg) => algs.add(alg));
      continue;
    }
    const alg = ALGORITHM_ORDER.find((name) => name.toLowerCase() === value.toLowerCase());
    if (!alg) {
      throw new Error(`Unknown signature algorithm "${value}". Use one of: ${[...Object.keys(KEY_PROFILES), 'both', ...ALGORITHM_ORDER].join(', ')}.`);
    }
    algs.add(alg);
  }
  if (!algs.size) return null;
  return sortAlgorithms(algs);
}

/** Identify the Free2PA algorithm for a Node KeyObject, or null if unsupported. */
export function algorithmForKey(keyObject) {
  const type = keyObject.asymmetricKeyType;
  for (const [alg, spec] of Object.entries(SIGNATURE_ALGORITHMS)) {
    if (spec.keyType !== type) continue;
    if (spec.namedCurve && keyObject.asymmetricKeyDetails?.namedCurve !== spec.namedCurve) continue;
    return alg;
  }
  return null;
}

let mlDsaSupport;
/** True when this Node.js build can sign and verify ML-DSA. */
export function mlDsaSupported() {
  if (mlDsaSupport === undefined) {
    try {
      generateKeyPairSync('ml-dsa-44');
      mlDsaSupport = true;
    } catch {
      mlDsaSupport = false;
    }
  }
  return mlDsaSupport;
}

export function mlDsaUnsupportedMessage() {
  return `This Node.js runtime (${process.version}) cannot use ML-DSA post-quantum signatures. Use Node.js 24.7 or newer.`;
}

/** Split a PEM bundle into its individual blocks, optionally filtered by label. */
export function splitPem(text, labelPattern = /.+/) {
  const blocks = [];
  const pattern = /-----BEGIN ([A-Z0-9 ]+)-----[\s\S]+?-----END \1-----/g;
  for (const match of String(text ?? '').matchAll(pattern)) {
    if (labelPattern.test(match[1])) blocks.push(match[0]);
  }
  return blocks;
}

/** Parse every certificate in a PEM bundle. */
export function parseCertificates(pemText) {
  const blocks = splitPem(pemText, /^CERTIFICATE$/);
  if (!blocks.length) throw new Error('No PEM certificate found.');
  return blocks.map((pem) => ({ pem, x509: new X509Certificate(pem) }));
}

/** Parse every private key in a PEM bundle. */
export function parsePrivateKeys(pemText) {
  const blocks = splitPem(pemText, /PRIVATE KEY$/);
  if (!blocks.length) throw new Error('No PEM private key found.');
  return blocks.map((pem) => createPrivateKey(pem));
}

/** Sign bytes with the given algorithm and private key; returns base64. */
export function signBytes(alg, privateKey, bytes) {
  const spec = SIGNATURE_ALGORITHMS[alg];
  if (!spec) throw new Error(`Unsupported signature algorithm: ${alg}.`);
  if (spec.postQuantum && !mlDsaSupported()) throw new Error(mlDsaUnsupportedMessage());
  return sign(spec.digest, Buffer.from(bytes, 'utf-8'), privateKey).toString('base64');
}

/**
 * Verify a base64 signature against an X509Certificate.
 * Refuses a certificate whose key type does not match `alg`, so a
 * signature cannot claim one algorithm while using another key.
 */
export function verifyBytes(alg, x509, bytes, signatureB64) {
  const spec = SIGNATURE_ALGORITHMS[alg];
  if (!spec) throw new Error(`Unsupported signature algorithm: ${alg}.`);
  if (spec.postQuantum && !mlDsaSupported()) throw new Error(mlDsaUnsupportedMessage());
  const keyAlg = algorithmForKey(x509.publicKey);
  if (keyAlg !== alg) {
    throw new Error(`Signature says ${alg} but its certificate holds a ${keyAlg ?? x509.publicKey.asymmetricKeyType} key.`);
  }
  return verify(spec.digest, Buffer.from(bytes, 'utf-8'), x509.publicKey, Buffer.from(signatureB64, 'base64'));
}
