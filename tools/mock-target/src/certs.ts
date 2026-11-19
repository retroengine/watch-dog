import { generateKeyPairSync, randomBytes } from 'node:crypto';
import forge from 'node-forge';

export type TestCertificates = {
  caPem: string;
  /** Signed by the test CA, valid for localhost, 127.0.0.1 and ::1. */
  good: KeyAndCert;
  /** Signed by the test CA but expired 30 days ago. */
  expired: KeyAndCert;
  /** Signed by the test CA but only valid for wrong-host.example. */
  wrongHost: KeyAndCert;
  /** Self-signed, not from any CA. */
  selfSigned: KeyAndCert;
};
export type KeyAndCert = { key: string; cert: string };

const DAY = 24 * 60 * 60 * 1000;
const LOCAL_NAMES = [
  { type: 2, value: 'localhost' },
  { type: 7, ip: '127.0.0.1' },
  { type: 7, ip: '::1' },
];

/**
 * Builds a throwaway CA and the four test certificates in memory (section 14.3).
 * Keys come from Node's native crypto (fast); node-forge builds the certificates because it can
 * set any validity dates, which the expired certificate needs.
 */
export function createTestCertificates(now = new Date()): TestCertificates {
  const caKeys = keyPair();
  const leafKeys = keyPair();
  const caAttrs = [{ name: 'commonName', value: 'Watchdog Test CA' }];

  const ca = buildCert({
    publicKey: caKeys.publicKey,
    subject: caAttrs,
    issuer: caAttrs,
    notBefore: new Date(now.getTime() - DAY),
    notAfter: new Date(now.getTime() + 365 * DAY),
    extensions: [
      { name: 'basicConstraints', cA: true, critical: true },
      { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
    ],
    signingKey: caKeys.privateKey,
  });

  const leaf = (cn: string, altNames: object[], notBefore: Date, notAfter: Date, selfSigned = false) => {
    const subject = [{ name: 'commonName', value: cn }];
    return {
      key: leafKeys.privatePem,
      cert: buildCert({
        publicKey: leafKeys.publicKey,
        subject,
        issuer: selfSigned ? subject : caAttrs,
        notBefore,
        notAfter,
        extensions: [
          { name: 'basicConstraints', cA: false },
          { name: 'extKeyUsage', serverAuth: true },
          { name: 'subjectAltName', altNames },
        ],
        signingKey: selfSigned ? leafKeys.privateKey : caKeys.privateKey,
      }),
    };
  };

  const validFrom = new Date(now.getTime() - DAY);
  const validTo = new Date(now.getTime() + 30 * DAY);
  return {
    caPem: ca,
    good: leaf('localhost', LOCAL_NAMES, validFrom, validTo),
    expired: leaf('localhost', LOCAL_NAMES, new Date(now.getTime() - 60 * DAY), new Date(now.getTime() - 30 * DAY)),
    wrongHost: leaf('wrong-host.example', [{ type: 2, value: 'wrong-host.example' }], validFrom, validTo),
    selfSigned: leaf('localhost', LOCAL_NAMES, validFrom, validTo, true),
  };
}

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privatePem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
  return {
    publicKey: forge.pki.publicKeyFromPem(publicKey.export({ type: 'spki', format: 'pem' }).toString()),
    privateKey: forge.pki.privateKeyFromPem(privatePem),
    privatePem,
  };
}

function buildCert(o: {
  publicKey: forge.pki.PublicKey;
  subject: forge.pki.CertificateField[];
  issuer: forge.pki.CertificateField[];
  notBefore: Date;
  notAfter: Date;
  extensions: object[];
  signingKey: forge.pki.PrivateKey;
}): string {
  const cert = forge.pki.createCertificate();
  cert.publicKey = o.publicKey;
  cert.serialNumber = `01${randomBytes(8).toString('hex')}`; // leading 01 keeps it positive
  cert.validity.notBefore = o.notBefore;
  cert.validity.notAfter = o.notAfter;
  cert.setSubject(o.subject);
  cert.setIssuer(o.issuer);
  cert.setExtensions(o.extensions);
  cert.sign(o.signingKey as forge.pki.rsa.PrivateKey, forge.md.sha256.create());
  return forge.pki.certificateToPem(cert);
}
