import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { config } from '../config.js';
import { canonicalJson } from '../utils/canonical.js';
import {
  algorithmForKey,
  parseCertificates,
  parsePrivateKeys,
  resolveAlgorithms,
  signBytes,
  sortAlgorithms,
  verifyBytes,
} from './algorithms.js';

export const SPEC_VERSION = 'free2pa/0.3.0';

/**
 * Sign a skill.md asset and return a Free2PA sidecar object.
 *
 * The sidecar contains:
 *   - claim: the manifest (claim_generator, assertions, asset hash, and
 *     signature_algs: the algorithms the publisher signed with)
 *   - signatures: one signature over canonicalJson(claim) per algorithm
 *     (ES256 and/or ML-DSA), each with its certificate
 *   - signature: a copy of the ES256 entry, when there is one, so Free2PA
 *     versions that predate free2pa/0.3.0 can still verify the receipt
 *
 * The certificate and key may each be a PEM bundle. Free2PA signs with every
 * key in the bundle (for example ES256 + ML-DSA-65), or only with the
 * algorithms named in `algorithms`.
 *
 * @param {object} opts
 * @param {string}  opts.content      Raw text content of the .md file
 * @param {string}  [opts.title]      dc:title (skill name)
 * @param {string}  [opts.actor]      Author name / handle
 * @param {string}  [opts.email]      Author email address
 * @param {string}  [opts.purpose]    What the skill does
 * @param {string|string[]} [opts.algorithms]  Limit signing to these algorithms
 *        ("ES256", "ML-DSA-65", "both", ...). Default: every key provided.
 * @returns {object} Sidecar JSON object
 */
async function readPem({ inlinePem, path }) {
  return inlinePem || readFile(path, 'utf-8');
}

/**
 * Pair each private key with its certificate and work out its algorithm.
 * Returns signers sorted ES256 first, then ML-DSA.
 */
export function loadSigningIdentity(certPem, keyPem, algorithms) {
  const certificates = parseCertificates(certPem);
  const keys = parsePrivateKeys(keyPem);
  const signers = [];
  for (const key of keys) {
    const alg = algorithmForKey(key);
    if (!alg) throw new Error(`Unsupported signing key type: ${key.asymmetricKeyType}.`);
    const certificate = certificates.find(({ x509 }) => {
      try { return x509.checkPrivateKey(key); } catch { return false; }
    });
    if (!certificate) throw new Error('Signing key does not match the selected certificate.');
    if (signers.some((signer) => signer.alg === alg)) {
      throw new Error(`The signing identity holds more than one ${alg} key.`);
    }
    signers.push({ alg, key, certificate });
  }

  const wanted = resolveAlgorithms(algorithms);
  const selected = wanted ? signers.filter((signer) => wanted.includes(signer.alg)) : signers;
  if (wanted) {
    const missing = wanted.filter((alg) => !signers.some((signer) => signer.alg === alg));
    if (missing.length) {
      throw new Error(`The signing identity has no ${missing.join(' or ')} key. It holds: ${signers.map((s) => s.alg).join(', ')}.`);
    }
  }
  const order = sortAlgorithms(selected.map((signer) => signer.alg));
  return order.map((alg) => selected.find((signer) => signer.alg === alg));
}

export async function signSkill({ content, title, actor, email, purpose, certPath, keyPath, certPem, keyPem, algorithms }) {
  const [resolvedCertPem, resolvedKeyPem] = await Promise.all([
    readPem({ inlinePem: certPem ?? process.env.FREE2PA_SIGNING_CERT_PEM, path: certPath ?? config.certPath }),
    readPem({ inlinePem: keyPem  ?? process.env.FREE2PA_SIGNING_KEY_PEM,  path: keyPath  ?? config.keyPath }),
  ]);
  const signers = loadSigningIdentity(
    resolvedCertPem,
    resolvedKeyPem,
    algorithms ?? process.env.FREE2PA_SIGNING_ALGS,
  );

  const now       = new Date().toISOString();
  const assetHash = createHash('sha256').update(content, 'utf-8').digest('hex');

  // ── Claim ────────────────────────────────────────────────────────────────
  const claim = {
    claim_generator: config.claimGenerator,
    claim_generator_info: [{ name: 'Free2PA', version: config.appVersion }],
    'dc:title': title || 'Untitled Skill',
    asset: {
      format:   'text/markdown',
      hash_alg: 'sha256',
      hash:     assetHash,
      content:  Buffer.from(content, 'utf-8').toString('base64'),
    },
    assertions: [
      {
        label: 'c2pa.actions',
        data: {
          actions: [{
            action:        'c2pa.created',
            when:          now,
            softwareAgent: { name: config.appName, version: config.appVersion },
            ...(actor ? { actor } : {}),
            ...(email ? { email } : {}),
          }],
        },
      },
      {
        label: 'org.free2pa.skill',
        data: {
          ...(purpose ? { purpose } : {}),
        },
      },
    ],
    signed_at: now,
    // Signed by every signature, so none can be stripped without detection.
    signature_algs: signers.map((signer) => signer.alg),
  };

  // ── Sign ─────────────────────────────────────────────────────────────────
  // Each algorithm signs canonicalJson(claim) independently.
  const claimBytes = canonicalJson(claim);
  const signatures = signers.map(({ alg, key, certificate }) => {
    const value = signBytes(alg, key, claimBytes);
    if (!verifyBytes(alg, certificate.x509, claimBytes, value)) {
      throw new Error('Signing key does not match the selected certificate.');
    }
    return { alg, cert_pem: certificate.pem.trim(), value };
  });

  const sidecar = { spec_version: SPEC_VERSION, claim, signatures };
  const classical = signatures.find((signature) => signature.alg === 'ES256');
  if (classical) sidecar.signature = classical;
  return sidecar;
}
