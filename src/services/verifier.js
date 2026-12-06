import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve, basename } from 'node:path';
import { config } from '../config.js';
import { canonicalJson } from '../utils/canonical.js';
import {
  isPostQuantum,
  parseCertificates,
  SIGNATURE_ALGORITHMS,
  verifyBytes,
} from './algorithms.js';

function describeCertificate(x509, now = Date.now()) {
  const validFrom = new Date(x509.validFrom);
  const validTo = new Date(x509.validTo);
  return {
    subject: x509.subject,
    issuer: x509.issuer,
    fingerprint256: x509.fingerprint256,
    validFrom: validFrom.toISOString(),
    validTo: validTo.toISOString(),
    valid: now >= validFrom.getTime() && now <= validTo.getTime(),
  };
}

/**
 * Verify a skill.md asset against its Free2PA sidecar.
 *
 * Accepts free2pa/0.2.0 sidecars (one ES256 `signature`) and free2pa/0.3.0
 * sidecars (a `signatures` list holding ES256 and/or ML-DSA signatures).
 * Every signature in the sidecar must verify, and each certificate must be
 * current and trusted.
 *
 * Returns three distinct verdicts:
 *   signatureValid — Did every signature verify against its certificate?
 *   hashMatch      — Does SHA-256 of the current file match the stored hash?
 *   trust          — Is every signing cert trusted under the requested profile?
 * plus `signatures` (per-algorithm detail) and `postQuantum` (true when a
 * valid ML-DSA signature protects the receipt).
 *
 * @param {object} opts
 * @param {string} opts.content      Raw text of the current .md file
 * @param {string} opts.sidecarText  Raw text of the .c2pa.json sidecar
 * @param {string} opts.trustProfile 'dev' | 'org' | 'public'
 * @param {boolean} [opts.requirePostQuantum]  Reject receipts without a valid ML-DSA signature
 */
export async function verifySkill({
  content,
  sidecarText,
  trustProfile = 'dev',
  certPath,
  trustStoreDir,
  requirePostQuantum = process.env.FREE2PA_REQUIRE_PQ === 'true',
}) {
  // ── Parse sidecar ────────────────────────────────────────────────────────
  let sidecar;
  try {
    sidecar = JSON.parse(sidecarText);
  } catch {
    return { success: false, error: 'Sidecar is not valid JSON.' };
  }

  const { claim } = sidecar;
  if (!claim) return { success: false, error: 'Sidecar is missing "claim".' };

  // free2pa/0.3.0 lists every signature; 0.2.0 has a single ES256 signature.
  // When `signatures` is present the legacy `signature` copy is ignored.
  const multi = Array.isArray(sidecar.signatures);
  const signatures = multi ? sidecar.signatures : (sidecar.signature ? [sidecar.signature] : []);
  if (!signatures.length) return { success: false, error: 'Sidecar is missing "signature".' };
  for (const signature of signatures) {
    if (!signature || !SIGNATURE_ALGORITHMS[signature.alg]) {
      return { success: false, error: `Unsupported signature algorithm: ${signature?.alg ?? '(missing)'}.` };
    }
    if (typeof signature.value !== 'string' || typeof signature.cert_pem !== 'string') {
      return { success: false, error: `Sidecar ${signature.alg} signature is incomplete.` };
    }
  }
  const algs = signatures.map((signature) => signature.alg);
  if (new Set(algs).size !== algs.length) {
    return { success: false, error: 'Sidecar contains more than one signature with the same algorithm.' };
  }
  if (claim.asset?.hash_alg !== 'sha256' || typeof claim.asset?.hash !== 'string') {
    return { success: false, error: 'Sidecar has an invalid or unsupported asset hash.' };
  }

  const now = Date.now();
  const parsed = [];
  for (const signature of signatures) {
    try {
      const certificates = parseCertificates(signature.cert_pem);
      if (certificates.length !== 1) throw new Error('expected exactly one certificate per signature');
      parsed.push({ signature, x509: certificates[0].x509 });
    } catch (error) {
      return { success: false, error: `Sidecar contains an invalid signing certificate: ${error.message}` };
    }
  }

  // ── 1. Hash binding ──────────────────────────────────────────────────────
  const currentHash = createHash('sha256').update(content, 'utf-8').digest('hex');
  const hashMatch   = currentHash === claim.asset?.hash;

  // ── 2. Signatures ────────────────────────────────────────────────────────
  // The signed claim names the algorithms the publisher used, so removing
  // one signature (for example the ML-DSA one) breaks verification.
  let algorithmError = null;
  const declared = claim.signature_algs;
  if (multi || declared !== undefined) {
    const matches = Array.isArray(declared)
      && declared.length === algs.length
      && declared.every((alg) => algs.includes(alg));
    if (!matches) {
      algorithmError = `Sidecar signatures (${algs.join(', ')}) do not match the algorithms named in the signed claim (${Array.isArray(declared) ? declared.join(', ') : 'none'}).`;
    }
  }

  const claimBytes = canonicalJson(claim);
  const anchors = await loadTrustAnchors(trustProfile, certPath, trustStoreDir);
  const results = parsed.map(({ signature, x509 }) => {
    let signatureValid = false;
    let signatureError = null;
    try {
      signatureValid = verifyBytes(signature.alg, x509, claimBytes, signature.value);
    } catch (error) {
      signatureError = error.message;
    }
    const certificate = describeCertificate(x509, now);
    let trust = trustFor(anchors, trustProfile, x509.fingerprint256);
    if (!certificate.valid) trust = expiredTrust(trustProfile, certificate);
    return {
      alg: signature.alg,
      postQuantum: isPostQuantum(signature.alg),
      signatureValid,
      signatureError,
      certificate,
      trust,
    };
  });

  const signatureValid = !algorithmError && results.every((result) => result.signatureValid);
  const signatureError = algorithmError
    ?? results.find((result) => result.signatureError)?.signatureError
    ?? null;
  const postQuantum = signatureValid && results.some((result) => result.postQuantum);

  // Combined certificate view: the first certificate's identity, current only
  // when every signing certificate is current.
  const certificate = {
    ...results[0].certificate,
    valid: results.every((result) => result.certificate.valid),
  };

  let trust = combineTrust(trustProfile, results);
  if (requirePostQuantum && !postQuantum && trust.trusted !== false) {
    trust = {
      profile: trustProfile,
      trusted: false,
      reason: 'POST_QUANTUM_REQUIRED',
      label: 'Post-quantum signature required',
      detail: `This verifier requires a valid ML-DSA signature; the receipt is signed with ${algs.join(', ')}.`,
    };
  }

  return {
    success:        true,
    signatureValid,
    signatureError,
    hashMatch,
    trust,
    certificate,
    algorithms:     algs,
    postQuantum,
    signatures:     results,
    claim,
    spec_version:   sidecar.spec_version,
  };
}

function expiredTrust(profile, certificate) {
  return {
    profile,
    trusted: false,
    reason: 'EXPIRED_CERT',
    label: 'Signing certificate is not current',
    detail: `Certificate validity window: ${certificate.validFrom} through ${certificate.validTo}.`,
  };
}

/** Every signing certificate must be trusted; report the first failure. */
function combineTrust(profile, results) {
  const failed = results.find((result) => result.trust.trusted === false);
  if (failed) {
    if (results.length === 1) return failed.trust;
    return { ...failed.trust, detail: `${failed.alg}: ${failed.trust.detail}` };
  }
  const unknown = results.find((result) => result.trust.trusted !== true);
  if (unknown) return unknown.trust;
  if (results.length === 1) return results[0].trust;
  const first = results[0].trust;
  return {
    ...first,
    detail: results.map((result) => `${result.alg}: ${result.trust.detail}`).join(' '),
  };
}

function fingerprintsIn(pemText) {
  return parseCertificates(pemText).map(({ x509 }) => x509.fingerprint256);
}

/**
 * Load the certificates the dev profile trusts: one selected certificate
 * file, or every .crt in the trust store. A .crt file may be a bundle
 * (for example an ES256 + ML-DSA-65 publisher identity).
 */
async function loadTrustAnchors(profile, certPathOverride, trustStoreDir) {
  if (profile !== 'dev') return null;
  if (certPathOverride) {
    const certId = basename(certPathOverride, '.crt');
    try {
      const fingerprints = fingerprintsIn(await readFile(certPathOverride, 'utf-8'));
      return { mode: 'explicit', certId, anchors: new Map(fingerprints.map((fp) => [fp, certId])) };
    } catch {
      return { mode: 'explicit', certId, error: 'Selected cert file could not be read.' };
    }
  }
  try {
    const directory = trustStoreDir ? resolve(trustStoreDir) : config.certsDir;
    const files = (await readdir(directory)).filter((file) => file.endsWith('.crt')).sort();
    const anchors = new Map();
    for (const file of files) {
      try {
        for (const fp of fingerprintsIn(await readFile(resolve(directory, file), 'utf-8'))) {
          if (!anchors.has(fp)) anchors.set(fp, basename(file, '.crt'));
        }
      } catch {}
    }
    return { mode: 'store', anchors };
  } catch {
    return { mode: 'store', error: 'Trust store unavailable.' };
  }
}

function trustFor(anchors, profile, fingerprint) {
  if (profile === 'dev') {
    if (anchors.error) {
      return { profile: 'dev', trusted: false, reason: 'TRUST_STORE_UNAVAILABLE', label: 'Server/Dev', detail: anchors.error };
    }
    const certId = anchors.anchors.get(fingerprint);
    if (anchors.mode === 'explicit') {
      const trusted = Boolean(certId);
      return {
        profile: 'dev',
        trusted,
        reason:  trusted ? 'EXPLICIT_MATCH' : 'UNTRUSTED_ISSUER',
        label:   trusted ? 'Server/Dev' : 'Not trusted under Server/Dev',
        detail:  trusted
          ? `Cert matches selected certificate: ${anchors.certId}`
          : `Cert does not match selected certificate: ${anchors.certId}`,
      };
    }
    if (certId) {
      return {
        profile: 'dev',
        trusted: true,
        reason:  'LOCAL_TRUST',
        label:   'Server/Dev',
        detail:  `Cert is in this server's trust store (matched: ${certId})`,
      };
    }
    return {
      profile: 'dev',
      trusted: false,
      reason:  'UNTRUSTED_ISSUER',
      label:   'Not trusted under Server/Dev',
      detail:  'Cert does not match any certificate in this server\'s trust store.',
    };
  }

  if (profile === 'org') {
    return {
      profile: 'org',
      trusted: null,
      reason:  'PROFILE_NOT_CONFIGURED',
      label:   'Org — not yet configured',
      detail:  'Configure a shared CA bundle to enable org-wide trust verification.',
    };
  }

  if (profile === 'public') {
    return {
      profile: 'public',
      trusted: false,
      reason:  'UNTRUSTED_ISSUER',
      label:   'Not trusted under Public',
      detail:  'Self-signed cert is not on a public trust list. Public trust requires a commercially-issued certificate.',
    };
  }

  return { profile, trusted: false, reason: 'UNKNOWN_PROFILE', label: 'Unknown profile', detail: '' };
}
