/** Pod IP range sizes from a node's spec.podCIDRs. Pure, shared by aggregate and network. */

const IPV4_BITS = 32;
/** Network and broadcast addresses are never handed to Pods. */
const IPV4_RESERVED = 2;
/** Each prefix bit halves the range. */
const BINARY = 2;

// IPv4 CIDR: accepts "10.244.1.0/24", rejects "fd00:10::/64" and "10.244.1.0".
// https://regex101.com/?regex=%5E%28%5Cd%7B1%2C3%7D%5C.%29%7B3%7D%5Cd%7B1%2C3%7D%5C%2F%28%5Cd%7B1%2C2%7D%29%24&testString=10.244.1.0%2F24
const IPV4_CIDR = /^(\d{1,3}\.){3}\d{1,3}\/(\d{1,2})$/;

/**
 * Usable Pod IPs in the node's IPv4 ranges, or null when there is none to count (no podCIDR: the
 * network plugin assigns IPs another way; or IPv6 only, where the range is not a practical limit).
 * Some IPAMs also keep a gateway address, so this is an upper bound by one.
 */
export function podIpCapacity(cidrs: string[] | undefined): number | null {
  const sizes = (cidrs ?? [])
    .map(c => IPV4_CIDR.exec(c.trim()))
    .filter((m): m is RegExpExecArray => m !== null)
    .map(m => Number(m[2]))
    .filter(prefix => prefix >= 0 && prefix <= IPV4_BITS)
    .map(prefix => Math.max(0, BINARY ** (IPV4_BITS - prefix) - IPV4_RESERVED));
  return sizes.length ? sizes.reduce((s, v) => s + v, 0) : null;
}
