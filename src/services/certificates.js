import { execFile } from 'node:child_process';
import { copyFile, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  algorithmForKey,
  DEFAULT_KEY_PROFILE,
  isPostQuantum,
  KEY_PROFILES,
  parseCertificates,
  SIGNATURE_ALGORITHMS,
} from './algorithms.js';

const execFileP = promisify(execFile);

export function certificateSlug(value) {
  return value.trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Describe a certificate file. A publisher identity may bundle several
 * certificates (for example ES256 + ML-DSA-65); the summary uses the first
 * certificate's names, the narrowest validity window, and lists every
 * algorithm.
 */
export function inspectCertificate(certPem, now = new Date()) {
  const timestamp = now.getTime();
  const certificates = parseCertificates(certPem).map(({ x509 }) => {
    const validFrom = new Date(x509.validFrom);
    const validTo = new Date(x509.validTo);
    const algorithm = algorithmForKey(x509.publicKey) ?? x509.publicKey.asymmetricKeyType;
    return {
      algorithm,
      postQuantum: isPostQuantum(algorithm),
      subject: x509.subject,
      issuer: x509.issuer,
      fingerprint256: x509.fingerprint256,
      validFrom: validFrom.toISOString(),
      validTo: validTo.toISOString(),
      current: timestamp >= validFrom.getTime() && timestamp <= validTo.getTime(),
    };
  });
  const [first] = certificates;
  const latestStart = certificates.reduce((a, c) => (c.validFrom > a ? c.validFrom : a), first.validFrom);
  const earliestEnd = certificates.reduce((a, c) => (c.validTo < a ? c.validTo : a), first.validTo);
  return {
    subject: first.subject,
    issuer: first.issuer,
    fingerprint256: first.fingerprint256,
    validFrom: latestStart,
    validTo: earliestEnd,
    current: certificates.every((certificate) => certificate.current),
    algorithms: certificates.map((certificate) => certificate.algorithm),
    postQuantum: certificates.some((certificate) => certificate.postQuantum),
    certificates,
  };
}

export async function addTrustedCertificate({ sourcePath, trustStore, id, overwrite = false } = {}) {
  const certPem = await readFile(sourcePath, 'utf8');
  const info = inspectCertificate(certPem);
  const certificateId = certificateSlug(id || basename(sourcePath, '.crt'));
  if (!certificateId) throw new Error('Cannot derive a valid certificate ID.');
  const directory = resolve(trustStore || 'certs');
  const destination = resolve(directory, `${certificateId}.crt`);
  await mkdir(directory, { recursive: true });
  if (!overwrite) {
    try {
      await readFile(destination);
      throw new Error(`Trusted certificate already exists: ${destination}`);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  await copyFile(sourcePath, destination);
  return { id: certificateId, path: destination, ...info };
}

export async function listTrustedCertificates(trustStore = 'certs') {
  const directory = resolve(trustStore);
  await mkdir(directory, { recursive: true });
  const files = (await readdir(directory)).filter((file) => file.endsWith('.crt')).sort();
  return Promise.all(files.map(async (file) => {
    const path = resolve(directory, file);
    try {
      const info = inspectCertificate(await readFile(path, 'utf8'));
      return { id: basename(file, '.crt'), path, valid: true, ...info };
    } catch (error) {
      return { id: basename(file, '.crt'), path, valid: false, error: error.message };
    }
  }));
}

export async function removeTrustedCertificate({ trustStore = 'certs', id } = {}) {
  const certificateId = certificateSlug(id || '');
  if (!certificateId || certificateId !== id) throw new Error('A valid certificate ID is required.');
  const path = resolve(trustStore, `${certificateId}.crt`);
  await unlink(path);
  return { id: certificateId, path };
}

function cleanSubjectValue(value, fallback) {
  const cleaned = String(value ?? fallback).replace(/[\r\n]/g, ' ').trim();
  if (!cleaned) throw new Error('Certificate subject values cannot be empty.');
  return cleaned.slice(0, 128);
}

export async function generateSigningCertificate({
  name,
  org = 'Free2PA',
  validityDays = 365,
  outputDir = '.free2pa',
  id,
  overwrite = false,
  algorithm = DEFAULT_KEY_PROFILE,
} = {}) {
  const profileName = String(algorithm || DEFAULT_KEY_PROFILE).toLowerCase();
  const algorithms = KEY_PROFILES[profileName === 'both' ? 'hybrid' : profileName];
  if (!algorithms) {
    throw new Error(`Unknown key algorithm "${algorithm}". Use one of: ${Object.keys(KEY_PROFILES).join(', ')}.`);
  }
  const commonName = cleanSubjectValue(name, 'Free2PA Publisher');
  const organization = cleanSubjectValue(org, 'Free2PA');
  const slug = certificateSlug(id || commonName);
  if (!slug) throw new Error('Certificate name must contain a letter or number.');

  const days = Math.min(Math.max(Number.parseInt(validityDays, 10) || 365, 1), 3650);
  const directory = resolve(outputDir);
  const keyPath = resolve(directory, `${slug}.key`);
  const certPath = resolve(directory, `${slug}.crt`);
  const configPath = resolve(directory, `.free2pa-${slug}-${process.pid}.cnf`);

  await mkdir(directory, { recursive: true });

  if (!overwrite) {
    for (const path of [keyPath, certPath]) {
      try {
        await readFile(path);
        throw new Error(`Refusing to overwrite existing file: ${path}`);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }

  const config = [
    '[req]',
    'distinguished_name = dn',
    'x509_extensions = v3',
    'prompt = no',
    '',
    '[dn]',
    `O = ${organization}`,
    `CN = ${commonName}`,
    '',
    '[v3]',
    'basicConstraints = critical, CA:FALSE',
    'keyUsage = critical, digitalSignature',
    'subjectKeyIdentifier = hash',
  ].join('\n');

  // One key and self-signed certificate per algorithm. A hybrid identity
  // stores both keys in one .key file and both certificates in one .crt file.
  const parts = algorithms.map((alg) => ({
    alg,
    keyPath: resolve(directory, `.free2pa-${slug}-${process.pid}-${alg}.key`),
    certPath: resolve(directory, `.free2pa-${slug}-${process.pid}-${alg}.crt`),
  }));

  try {
    await writeFile(configPath, config, { mode: 0o600 });
    for (const part of parts) {
      try {
        await execFileP('openssl', ['genpkey', ...SIGNATURE_ALGORITHMS[part.alg].opensslArgs, '-out', part.keyPath]);
      } catch (error) {
        if (isPostQuantum(part.alg)) {
          throw new Error(`OpenSSL could not create an ${part.alg} key. Post-quantum keys need the OpenSSL 3.5+ command-line tool; upgrade OpenSSL, or use --alg es256 for a classical-only identity. (${error.stderr?.trim() || error.message})`);
        }
        throw error;
      }
      await execFileP('openssl', [
        'req', '-new', '-x509', '-key', part.keyPath, '-out', part.certPath,
        '-days', String(days), '-config', configPath,
      ]);
    }
    const keys = await Promise.all(parts.map((part) => readFile(part.keyPath, 'utf8')));
    const certs = await Promise.all(parts.map((part) => readFile(part.certPath, 'utf8')));
    await writeFile(keyPath, keys.map((pem) => pem.trim()).join('\n') + '\n', { mode: 0o600 });
    await writeFile(certPath, certs.map((pem) => pem.trim()).join('\n') + '\n', { mode: 0o644 });
    return { id: slug, keyPath, certPath, validityDays: days, algorithms };
  } catch (error) {
    await Promise.all([
      unlink(keyPath).catch(() => {}),
      unlink(certPath).catch(() => {}),
    ]);
    throw error;
  } finally {
    await Promise.all([
      unlink(configPath).catch(() => {}),
      ...parts.flatMap((part) => [unlink(part.keyPath).catch(() => {}), unlink(part.certPath).catch(() => {})]),
    ]);
  }
}
