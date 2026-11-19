import { mkdirSync, writeFileSync } from 'node:fs';
import { startMockTarget } from './server';

const target = await startMockTarget({
  httpPort: 4000,
  secondPort: 4001,
  httpsPorts: { good: 4443, expired: 4444, wrongHost: 4445, selfSigned: 4446 },
});

// So curl can trust the test CA: curl --cacert tools/mock-target/.certs/ca.pem https://127.0.0.1:4443/ok
const certDir = new URL('../.certs/', import.meta.url);
mkdirSync(certDir, { recursive: true });
writeFileSync(new URL('ca.pem', certDir), target.caPem ?? '');

console.log(
  `mock target on http://127.0.0.1:${target.httpPort} (second origin :${target.secondPort}), https :4443-4446`,
);

function stop(signal: string) {
  console.log(`received ${signal}, shutting down`);
  void target.close();
}
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
