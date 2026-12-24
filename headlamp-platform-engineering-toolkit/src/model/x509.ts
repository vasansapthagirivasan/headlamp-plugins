/**
 * A minimal, dependency-free X.509 reader: PEM → DER → the fields an operator needs (subject,
 * issuer, SANs, validity, CA flag, key type, serial). Public certificates only: this module is
 * never given private key material (see api/sources.ts stripSecretValues).
 */

export interface Cert {
  subject: string;
  subjectCN: string;
  issuer: string;
  issuerCN: string;
  serial: string;
  notBefore: Date;
  notAfter: Date;
  dnsNames: string[];
  ipAddresses: string[];
  isCA: boolean;
  selfSigned: boolean;
  keyAlgorithm: string;
  signatureAlgorithm: string;
}

interface Node {
  tag: number;
  start: number;
  len: number;
  /** Offset of the content (after tag and length). */
  body: number;
}

const BIT7 = 0x80;
const LOW7 = 0x7f;
const BYTE = 256;
const CONSTRUCTED_CONTEXT = 0xa0;
const TAG_INTEGER = 0x02;
const TAG_BOOLEAN = 0x01;
const TAG_OCTET = 0x04;
const TAG_BITSTRING = 0x03;
const TAG_GENTIME = 0x18;
const TAG_SAN_DNS = 0x82;
const TAG_SAN_IP = 0x87;
const IPV4_LEN = 4;
const IPV6_GROUP = 2;
const HEX = 16;
const HEX_PAD = 2;
const OID_FIRST = 40;
const Y2K_PIVOT = 50;
const CENTURY_19 = 1900;
const CENTURY_20 = 2000;
const RSA_BITS_PER_BYTE = 8;
/** Tag byte + short-form length byte. */
const HEADER_LEN = 2;
const SHORT_YEAR = 2;
const LONG_YEAR = 4;
const FIELD_LEN = 2;
/** month, day, hour, minute, second after the year. */
const TIME_FIELDS = 5;
const EXTENSIONS_TAG = CONSTRUCTED_CONTEXT | 3;

function read(der: Uint8Array, offset: number): Node {
  const tag = der[offset];
  let len = der[offset + 1];
  let body = offset + HEADER_LEN;
  if (len & BIT7) {
    const n = len & LOW7;
    len = [...der.slice(body, body + n)].reduce((a, b) => a * BYTE + b, 0);
    body += n;
  }
  return { tag, start: offset, len, body };
}

/** Direct children of a constructed node. */
function children(der: Uint8Array, n: Node): Node[] {
  const out: Node[] = [];
  const end = n.body + n.len;
  const step = (offset: number): void => {
    if (offset >= end) return;
    const c = read(der, offset);
    out.push(c);
    step(c.body + c.len);
  };
  step(n.body);
  return out;
}

const bytes = (der: Uint8Array, n: Node) => der.slice(n.body, n.body + n.len);
const text = (der: Uint8Array, n: Node) => new TextDecoder().decode(bytes(der, n));
const hex = (b: Uint8Array) => [...b].map(x => x.toString(HEX).padStart(HEX_PAD, '0')).join('');

function oid(der: Uint8Array, n: Node): string {
  const b = bytes(der, n);
  const first = [Math.floor(b[0] / OID_FIRST), b[0] % OID_FIRST];
  const rest = [...b.slice(1)].reduce<{ out: number[]; acc: number }>(
    (s, x) => {
      const acc = s.acc * BIT7 + (x & LOW7);
      return x & BIT7 ? { out: s.out, acc } : { out: [...s.out, acc], acc: 0 };
    },
    { out: [], acc: 0 }
  ).out;
  return [...first, ...rest].join('.');
}

const DN_SHORT: Record<string, string> = {
  '2.5.4.3': 'CN',
  '2.5.4.6': 'C',
  '2.5.4.7': 'L',
  '2.5.4.8': 'ST',
  '2.5.4.10': 'O',
  '2.5.4.11': 'OU',
  '1.2.840.113549.1.9.1': 'emailAddress',
};

function name(der: Uint8Array, n: Node): { dn: string; cn: string } {
  const parts = children(der, n).flatMap(set =>
    children(der, set).map(atv => {
      const [type, value] = children(der, atv);
      return { key: DN_SHORT[oid(der, type)] ?? oid(der, type), value: text(der, value) };
    })
  );
  return {
    dn: parts.map(p => `${p.key}=${p.value}`).join(', '),
    cn: parts.find(p => p.key === 'CN')?.value ?? '',
  };
}

function time(der: Uint8Array, n: Node): Date {
  const s = text(der, n);
  const long = n.tag === TAG_GENTIME;
  const yearLen = long ? LONG_YEAR : SHORT_YEAR;
  const y = Number(s.slice(0, yearLen));
  const year = long ? y : y + (y < Y2K_PIVOT ? CENTURY_20 : CENTURY_19);
  const at = (i: number) => Number(s.slice(yearLen + i * FIELD_LEN, yearLen + (i + 1) * FIELD_LEN));
  const [mo, d, h, mi, se] = Array.from({ length: TIME_FIELDS }, (_, i) => at(i));
  return new Date(Date.UTC(year, mo - 1, d, h, mi, se || 0));
}

const KEY_ALG: Record<string, string> = {
  '1.2.840.113549.1.1.1': 'RSA',
  '1.2.840.10045.2.1': 'ECDSA',
  '1.3.101.112': 'Ed25519',
};
const CURVE: Record<string, string> = {
  '1.2.840.10045.3.1.7': 'P-256',
  '1.3.132.0.34': 'P-384',
  '1.3.132.0.35': 'P-521',
};
const SIG_ALG: Record<string, string> = {
  '1.2.840.113549.1.1.11': 'SHA256-RSA',
  '1.2.840.113549.1.1.12': 'SHA384-RSA',
  '1.2.840.113549.1.1.13': 'SHA512-RSA',
  '1.2.840.113549.1.1.5': 'SHA1-RSA',
  '1.2.840.10045.4.3.2': 'ECDSA-SHA256',
  '1.2.840.10045.4.3.3': 'ECDSA-SHA384',
  '1.3.101.112': 'Ed25519',
};

function keyAlgorithm(der: Uint8Array, spki: Node): string {
  const [alg, key] = children(der, spki);
  const [algOid, params] = children(der, alg);
  const id = oid(der, algOid);
  const kind = KEY_ALG[id] ?? id;
  if (kind === 'ECDSA' && params) return `ECDSA ${CURVE[oid(der, params)] ?? ''}`.trim();
  if (kind === 'RSA' && key?.tag === TAG_BITSTRING) {
    // BIT STRING: one padding byte, then SEQUENCE { modulus INTEGER, exponent INTEGER }.
    const inner = read(der, key.body + 1);
    const modulus = children(der, inner)[0];
    const leadingZero = der[modulus.body] === 0 ? 1 : 0;
    return `RSA ${(modulus.len - leadingZero) * RSA_BITS_PER_BYTE}`;
  }
  return kind;
}

const SAN = '2.5.29.17';
const BASIC_CONSTRAINTS = '2.5.29.19';

function ipText(b: Uint8Array): string {
  if (b.length === IPV4_LEN) return [...b].join('.');
  const groups = Array.from({ length: b.length / IPV6_GROUP }, (_, i) =>
    ((b[i * IPV6_GROUP] << RSA_BITS_PER_BYTE) | b[i * IPV6_GROUP + 1]).toString(HEX)
  );
  return groups.join(':');
}

export function parseDer(der: Uint8Array): Cert {
  const root = read(der, 0);
  const [tbs, sigAlg] = children(der, root);
  const t = children(der, tbs);
  // [0] version is optional (v1 certificates omit it).
  const fields = t[0].tag === CONSTRUCTED_CONTEXT ? t.slice(1) : t;
  const [serial, , issuerNode, validity, subjectNode, spki, ...rest] = fields;
  const [nb, na] = children(der, validity);
  const issuer = name(der, issuerNode);
  const subject = name(der, subjectNode);
  const ext = rest.find(r => r.tag === EXTENSIONS_TAG);
  const exts = ext ? children(der, children(der, ext)[0]) : [];
  const extValue = (id: string): Node | null => {
    const e = exts.find(x => oid(der, children(der, x)[0]) === id);
    if (!e) return null;
    const octet = children(der, e).find(c => c.tag === TAG_OCTET);
    return octet ? read(der, octet.body) : null;
  };
  const sanNode = extValue(SAN);
  const san = sanNode ? children(der, sanNode) : [];
  const bc = extValue(BASIC_CONSTRAINTS);
  const bcFirst = bc ? children(der, bc)[0] : undefined;
  return {
    subject: subject.dn,
    subjectCN: subject.cn,
    issuer: issuer.dn,
    issuerCN: issuer.cn,
    serial: serial.tag === TAG_INTEGER ? hex(bytes(der, serial)) : '',
    notBefore: time(der, nb),
    notAfter: time(der, na),
    dnsNames: san.filter(n => n.tag === TAG_SAN_DNS).map(n => text(der, n)),
    ipAddresses: san.filter(n => n.tag === TAG_SAN_IP).map(n => ipText(bytes(der, n))),
    isCA: !!bcFirst && bcFirst.tag === TAG_BOOLEAN && der[bcFirst.body] !== 0,
    selfSigned: issuer.dn === subject.dn,
    keyAlgorithm: keyAlgorithm(der, spki),
    signatureAlgorithm:
      SIG_ALG[oid(der, children(der, sigAlg)[0])] ?? oid(der, children(der, sigAlg)[0]),
  };
}

// One PEM certificate block: accepts "-----BEGIN CERTIFICATE-----\nMIIB...\n-----END CERTIFICATE-----";
// rejects "-----BEGIN PRIVATE KEY-----" blocks (never matched, never decoded).
// https://regex101.com/?regex=-----BEGIN%20CERTIFICATE-----%28%5B%5Cs%5CS%5D%2A%3F%29-----END%20CERTIFICATE-----&testString=-----BEGIN%20CERTIFICATE-----%0AMIIB%0A-----END%20CERTIFICATE-----
const PEM_CERT = /-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/g;
// Whitespace inside base64: accepts "MII B\nAA"; rejects nothing else.
// https://regex101.com/?regex=%5Cs%2B&testString=MII%20B%0AAA
const WHITESPACE = /\s+/g;

const decodeBase64 = (b64: string): Uint8Array =>
  Uint8Array.from(atob(b64.replace(WHITESPACE, '')), c => c.charCodeAt(0));

/** Every certificate in a PEM bundle, in file order. Unparseable blocks are reported, not thrown. */
export function parsePem(pem: string): { certs: Cert[]; errors: number } {
  const blocks = [...pem.matchAll(PEM_CERT)].map(m => m[1]);
  const parsed = blocks.map(b => {
    try {
      return parseDer(decodeBase64(b));
    } catch {
      return null;
    }
  });
  return {
    certs: parsed.filter((c): c is Cert => c !== null),
    errors: parsed.filter(c => c === null).length,
  };
}

/** Secret data values are base64 of the PEM text. */
export function parseSecretField(b64: string | undefined): { certs: Cert[]; errors: number } {
  if (!b64) return { certs: [], errors: 0 };
  try {
    return parsePem(atob(b64.replace(WHITESPACE, '')));
  } catch {
    return { certs: [], errors: 1 };
  }
}

/** RFC 6125 matching: "*.example.com" covers "a.example.com", not "a.b.example.com". */
export function coversHost(cert: Cert, host: string): boolean {
  const h = host.toLowerCase();
  const names = cert.dnsNames.length ? cert.dnsNames : [cert.subjectCN];
  return names.some(n => {
    const name = n.toLowerCase();
    if (name === h) return true;
    if (!name.startsWith('*.')) return false;
    const suffix = name.slice(1);
    return h.endsWith(suffix) && !h.slice(0, h.length - suffix.length).includes('.');
  });
}
