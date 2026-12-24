/* eslint-disable no-magic-numbers -- test fixtures are literal manifests */
import { describe, expect, it } from 'vitest';
import { missingTlsSecrets, viewCertificates, viewIssuers, viewTlsSecrets } from './certs';
import { snapshotOf } from './snapshot';
import { LEAF, ROOT_CA } from './testCerts';
import { ingress } from './testFixtures';
import { coversHost, parsePem } from './x509';

const b64 = (s: string) => btoa(s);
const NOW = Date.parse('2027-02-20T00:00:00Z');

describe('x509', () => {
  const [leaf] = parsePem(LEAF).certs;
  const [root] = parsePem(ROOT_CA).certs;

  it('reads subject, issuer, validity, SANs, key and CA flag', () => {
    expect(leaf.subjectCN).toBe('shop.example.com');
    expect(leaf.issuer).toBe('O=Example, CN=Example Root CA');
    expect(leaf.notAfter.toISOString()).toBe('2027-03-01T00:00:00.000Z');
    expect(leaf.dnsNames).toEqual(['shop.example.com', '*.api.example.com']);
    expect(leaf.ipAddresses).toEqual(['10.0.0.7']);
    expect(leaf.keyAlgorithm).toBe('RSA 2048');
    expect(leaf.isCA).toBe(false);
    expect(leaf.serial.toUpperCase()).toBe('32F883F382586E53F32BE1B07137E258E6EDA006');
    expect(root.isCA).toBe(true);
    expect(root.selfSigned).toBe(true);
    expect(root.keyAlgorithm).toBe('ECDSA P-256');
  });

  it('parses every certificate of a bundle and ignores non-certificate blocks', () => {
    const r = parsePem(
      `${LEAF}\n-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n${ROOT_CA}`
    );
    expect(r.certs.map(c => c.subjectCN)).toEqual(['shop.example.com', 'Example Root CA']);
    expect(r.errors).toBe(0);
  });

  it('matches wildcards one label deep only', () => {
    expect(coversHost(leaf, 'v1.api.example.com')).toBe(true);
    expect(coversHost(leaf, 'a.v1.api.example.com')).toBe(false);
    expect(coversHost(leaf, 'www.example.com')).toBe(false);
  });
});

describe('certificate inventory', () => {
  const secret = (name: string, crt: string, ca?: string) => ({
    metadata: { name, namespace: 'default' },
    type: 'kubernetes.io/tls',
    keys: ['tls.crt', 'tls.key'],
    certs: { tlsCrt: b64(crt), caCrt: ca ? b64(ca) : undefined },
  });

  it('flags a host the certificate does not cover and a near expiry', () => {
    const s = snapshotOf({
      tlsSecrets: [secret('shop-tls', LEAF, ROOT_CA)],
      ingresses: [ingress('shop', 'www.example.com', 'web', 80, 'shop-tls')],
      certificates: [],
    });
    const [v] = viewTlsSecrets(s, NOW);
    expect(v.daysLeft).toBe(9);
    expect(v.chain[0].issuerFound).toBe('ca.crt');
    const text = v.findings.map(f => f.text).join(' ');
    expect(text).toContain('serves www.example.com, which the certificate does not cover');
    expect(text).toContain('Expires in 9 day(s)');
    expect(v.severity).toBe('error');
  });

  it('downgrades expiry to info when cert-manager will renew it', () => {
    const s = snapshotOf({
      tlsSecrets: [secret('shop-tls', LEAF)],
      certificates: [
        {
          metadata: { name: 'shop', namespace: 'default' },
          spec: { secretName: 'shop-tls', issuerRef: { name: 'ca', kind: 'ClusterIssuer' } },
          status: {
            conditions: [{ type: 'Ready', status: 'True' }],
            renewalTime: '2099-01-01T00:00:00Z',
          },
        },
      ],
    });
    const [v] = viewTlsSecrets(s, NOW);
    expect(v.managedBy?.metadata.name).toBe('shop');
    expect(v.findings.find(f => f.text.includes('renews it'))?.severity).toBe('info');
  });

  it('reports a Certificate whose issuer does not exist and a missing TLS Secret', () => {
    const s = snapshotOf({
      certificates: [
        {
          metadata: { name: 'x', namespace: 'default' },
          spec: { secretName: 'x-tls', issuerRef: { name: 'letsencrypt', kind: 'ClusterIssuer' } },
          status: { conditions: [{ type: 'Ready', status: 'False', reason: 'Pending' }] },
        },
      ],
      issuers: [],
      clusterIssuers: [
        {
          metadata: { name: 'ca' },
          spec: { ca: { secretName: 'root' } },
          status: { conditions: [{ type: 'Ready', status: 'True' }] },
        },
      ],
      tlsSecrets: [],
      secrets: [],
      ingresses: [ingress('web', 'web.example.com', 'web', 80, 'web-tls')],
    });
    const issuers = viewIssuers(s);
    expect(issuers[0]).toMatchObject({ type: 'CA', certificates: 0 });
    const [c] = viewCertificates(s, issuers, NOW);
    expect(c.findings[0].text).toContain('ClusterIssuer "letsencrypt" does not exist');
    expect(missingTlsSecrets(s).map(m => m.secret)).toEqual(['default/web-tls']);
  });
});
