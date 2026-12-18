import dns, { type LookupAddress, type LookupOptions } from "node:dns";
import net from "node:net";

/**
 * Keeps the website crawler on the public internet. The crawl start URL came
 * straight from the request, any scheme and any host, and redirects were
 * followed, so the server could be made to fetch internal services, the
 * cloud metadata endpoint or itself, and save what it found into a
 * project's knowledge base.
 *
 * Three layers:
 *  1. assertPublicHttpUrl: before a crawl starts, the URL must be http(s)
 *     with no credentials, and every address its host resolves to must be
 *     public;
 *  2. publicOnlyRequestOptions().lookup: every connection, including after a
 *     redirect, re-checks the addresses it's about to connect to, so a host
 *     that resolves to a public address first and a private one later
 *     (DNS rebinding) is still refused;
 *  3. publicOnlyRequestOptions().beforeRedirect: a redirect must stay on
 *     http(s), and a redirect to a literal IP address (which skips DNS) must
 *     be public.
 */

const PRIVATE_V4: [string, number][] = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24], // documentation
  ["192.168.0.0", 16],
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
];

const PRIVATE_V6: [string, number][] = [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  // IPv4-mapped addresses (::ffff:a.b.c.d) are judged as the IPv4 address they carry.
  ["64:ff9b::", 96], // NAT64
  ["100::", 64], // discard
  ["2001:db8::", 32], // documentation
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
];

// Separate lists: a BlockList also matches IPv4 addresses against IPv4-mapped
// IPv6 rules, so mixing them would block every IPv4 address.
const blockedV4 = new net.BlockList();
for (const [address, prefix] of PRIVATE_V4) blockedV4.addSubnet(address, prefix, "ipv4");
const blockedV6 = new net.BlockList();
for (const [address, prefix] of PRIVATE_V6) blockedV6.addSubnet(address, prefix, "ipv6");

/** The IPv4 address inside an IPv4-mapped IPv6 address (::ffff:7f00:1 or ::ffff:127.0.0.1), if it is one. */
function mappedIPv4(ip: string): string | null {
  // The URL parser writes IPv6 in one canonical form: ::ffff:7f00:1.
  const canonical = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  const m = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
  if (!m) return null;
  const hi = parseInt(m[1], 16);
  const lo = parseInt(m[2], 16);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

/** Is this an address on the public internet? Anything that isn't a valid IP is not. */
export function isPublicAddress(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) return !blockedV4.check(ip, "ipv4");
  if (version === 6) {
    const v4 = mappedIPv4(ip);
    if (v4) return isPublicAddress(v4);
    return !blockedV6.check(ip, "ipv6");
  }
  return false;
}

export class BlockedUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BlockedUrlError";
  }
}

const PRIVATE_MESSAGE = "That address points to a private or internal network, so it can't be crawled.";

const hostOf = (hostname: string) => hostname.replace(/^\[|\]$/g, "");

async function resolveAll(host: string): Promise<string[]> {
  const found = await dns.promises.lookup(host, { all: true, verbatim: true });
  return found.map((a) => a.address);
}

/** Checks a URL before anything is fetched from it. Throws BlockedUrlError with a reason for the writer. */
export async function assertPublicHttpUrl(
  raw: string,
  resolve: (host: string) => Promise<string[]> = resolveAll,
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BlockedUrlError("That isn't a valid web address.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new BlockedUrlError("Only http:// and https:// addresses can be crawled.");
  if (url.username || url.password)
    throw new BlockedUrlError("Addresses with a user name or password in them can't be crawled.");
  const host = hostOf(url.hostname);
  let addresses: string[];
  try {
    addresses = net.isIP(host) ? [host] : await resolve(host);
  } catch {
    throw new BlockedUrlError(`Couldn't find ${host}. Check the address.`);
  }
  if (addresses.length === 0 || addresses.some((a) => !isPublicAddress(a))) throw new BlockedUrlError(PRIVATE_MESSAGE);
  return url;
}

/** The callback axios gives a custom `lookup`; axios itself handles the `all` option. */
type AxiosLookupCallback = (err: Error | null, addresses: { address: string; family: 4 | 6 }[]) => void;

/**
 * Options for axios (or Node http) that refuse to connect to, or be
 * redirected to, anything but public addresses. `isAllowed` is for tests.
 */
export function publicOnlyRequestOptions(isAllowed: (ip: string) => boolean = isPublicAddress) {
  return {
    lookup(hostname: string, options: object, callback: AxiosLookupCallback) {
      dns.lookup(hostname, { ...(options as LookupOptions), all: true }, (err, found) => {
        if (err) return callback(err, []);
        const list = found as LookupAddress[];
        if (list.length === 0 || list.some((a) => !isAllowed(a.address)))
          return callback(Object.assign(new BlockedUrlError(PRIVATE_MESSAGE), { code: "EBLOCKED" }), []);
        callback(
          null,
          list.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 })),
        );
      });
    },
    beforeRedirect(options: Record<string, unknown>) {
      const protocol = String(options.protocol ?? "");
      if (protocol !== "http:" && protocol !== "https:")
        throw new BlockedUrlError("The site redirected to an address that isn't http or https.");
      const host = hostOf(String(options.hostname ?? options.host ?? ""));
      // A literal IP skips DNS (and so the lookup check above): judge it here.
      if (net.isIP(host) && !isAllowed(host)) throw new BlockedUrlError(PRIVATE_MESSAGE);
    },
  };
}

/** For URLs already queued: a literal private IP is skipped without a request. */
export function isLiteralPrivateHost(raw: string): boolean {
  try {
    const host = hostOf(new URL(raw).hostname);
    return net.isIP(host) !== 0 && !isPublicAddress(host);
  } catch {
    return true;
  }
}
