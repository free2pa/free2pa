#!/usr/bin/env node
/**
 * Re-sign the bundled demo receipts (public/demo/**) with hybrid
 * ES256 + ML-DSA-65 publisher identities.
 *
 * Demo publisher keys live in .free2pa/demo-keys/ (git-ignored). A publisher
 * whose key is missing, expired, or not hybrid is regenerated, and its public
 * certificate is copied to every trust store that should hold it. Each
 * receipt is re-signed over the content it originally signed (claim.asset.content),
 * so "tampered" and "changed" demos stay tampered.
 *
 * Usage: node scripts/refresh-demo-signatures.mjs [--days N]
 */
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateSigningCertificate, inspectCertificate } from '../src/services/certificates.js';
import { signSkill } from '../src/services/signer.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const keyDir = resolve(root, '.free2pa', 'demo-keys');
const daysFlag = process.argv.indexOf('--days');
const days = daysFlag !== -1 ? Number.parseInt(process.argv[daysFlag + 1], 10) : 1095;

const publishers = {
  'build-week-demo': {
    name: 'Free2PA Build Week Trusted Publisher',
    org: 'Free2PA',
    trustCopies: ['demo_certs/build-week-demo.crt', 'certs/build-week-demo.crt'],
  },
  'outside-publisher': {
    name: 'Visiting Publisher Outside Group',
    org: 'Independent',
    trustCopies: ['public/demo/outside/outside-publisher.crt'],
  },
  'hello-outside': {
    name: 'Hello Agent Outside Publisher',
    org: 'Free2PA',
    trustCopies: [],
  },
  // The local Free2PA signing identity (certs/signing.*) signs the Hello
  // World receipts. It is not regenerated here; add keys to it by hand.
  signing: {
    certPath: 'certs/signing.crt',
    keyPath: 'certs/signing.key',
    trustCopies: ['public/demo/hello-agent/trusted-publishers/local-console.crt'],
  },
};

const receipts = [
  ['public/demo/trusted/SKILL.md.c2pa.json', 'build-week-demo'],
  ['public/demo/tampered/SKILL.md.c2pa.json', 'build-week-demo'],
  ['public/demo/outside/SKILL.md.c2pa.json', 'outside-publisher'],
  ['public/demo/hello-agent/trusted/SOUL.md.c2pa.json', 'signing'],
  ['public/demo/hello-agent/changed/SOUL.md.c2pa.json', 'signing'],
  ['public/demo/hello-agent/outside/SOUL.md.c2pa.json', 'hello-outside'],
];

async function usable(certPath) {
  try {
    const info = inspectCertificate(await readFile(certPath, 'utf8'));
    const remainingDays = (new Date(info.validTo) - Date.now()) / 86_400_000;
    return info.current && info.postQuantum && info.algorithms.includes('ES256') && remainingDays > 30;
  } catch {
    return false;
  }
}

async function identityFor(id) {
  const publisher = publishers[id];
  if (publisher.resolved) return publisher.resolved;
  let certPath = publisher.certPath ? resolve(root, publisher.certPath) : resolve(keyDir, `${id}.crt`);
  let keyPath = publisher.keyPath ? resolve(root, publisher.keyPath) : resolve(keyDir, `${id}.key`);

  if (!(await usable(certPath))) {
    if (publisher.certPath) {
      throw new Error(`${publisher.certPath} must be a current ES256 + ML-DSA identity; update it by hand.`);
    }
    const generated = await generateSigningCertificate({
      name: publisher.name,
      org: publisher.org,
      id,
      outputDir: keyDir,
      validityDays: days,
      overwrite: true,
      algorithm: 'hybrid',
    });
    ({ certPath, keyPath } = generated);
    console.log(`Generated ${id} (${generated.algorithms.join(' + ')}, ${days} days)`);
  }
  for (const copy of publisher.trustCopies) {
    await copyFile(certPath, resolve(root, copy));
    console.log(`  trust copy ${copy}`);
  }
  publisher.resolved = { certPath, keyPath };
  return publisher.resolved;
}

for (const [receiptPath, publisherId] of receipts) {
  const path = resolve(root, receiptPath);
  const old = JSON.parse(await readFile(path, 'utf8'));
  const { claim } = old;
  const content = Buffer.from(claim.asset.content, 'base64').toString('utf8');
  const action = claim.assertions.find((a) => a.label === 'c2pa.actions')?.data.actions[0] ?? {};
  const skill = claim.assertions.find((a) => a.label === 'org.free2pa.skill')?.data ?? {};
  const sidecar = await signSkill({
    content,
    title: claim['dc:title'],
    actor: action.actor,
    email: action.email,
    purpose: skill.purpose,
    ...(await identityFor(publisherId)),
  });
  await writeFile(path, `${JSON.stringify(sidecar, null, 2)}\n`);
  console.log(`Signed ${receiptPath} (${sidecar.signatures.map((s) => s.alg).join(' + ')})`);
}
