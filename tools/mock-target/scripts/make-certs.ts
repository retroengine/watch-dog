// Writes the test CA and certificates to tools/mock-target/.certs/ (gitignored) for manual use.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createTestCertificates } from '../src/certs';

const dir = new URL('../.certs/', import.meta.url);
mkdirSync(dir, { recursive: true });
const certs = createTestCertificates();
writeFileSync(new URL('ca.pem', dir), certs.caPem);
for (const name of ['good', 'expired', 'wrongHost', 'selfSigned'] as const) {
  writeFileSync(new URL(`${name}.key.pem`, dir), certs[name].key);
  writeFileSync(new URL(`${name}.cert.pem`, dir), certs[name].cert);
}
console.log(`wrote test certificates to ${dir.pathname}`);
