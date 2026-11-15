import { isIP } from "node:net";

/**
 * Network policy for everything the research agent opens. A page is fetched only when its URL is http(s), carries no
 * credentials, uses a standard port, names a public host, and every address that host resolves to is public. The same
 * check runs again for every redirect hop, and the connection uses the address that was checked (see pageFetcher.ts),
 * so a DNS answer cannot change between the check and the connection.
 */
export interface NetworkPolicy {
  allowHost(hostname: string): boolean;
  allowAddress(address: string): boolean;
  allowPort(port: string, protocol: string): boolean;
}

export class BlockedUrlError extends Error {
  override readonly name = "BlockedUrlError";
  constructor(readonly reason: "scheme" | "credentials" | "port" | "host" | "address" | "malformed" | "length", message: string) {
    super(message);
  }
}

const maxUrlLength = 2_048;

// Names that only mean something inside a private network, plus the special-use TLDs of RFC 6761 and RFC 6762.
const privateSuffixes = ["localhost", "local", "internal", "intranet", "lan", "home", "home.arpa", "corp", "private",
  "localdomain", "test", "invalid", "example", "onion", "arpa"];

function v4(address: string): number | undefined {
  const parts = address.split(".");
  if (parts.length !== 4) return undefined;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return undefined;
    value = value * 256 + Number(part);
  }
  return value;
}

const cidr4 = (base: string, bits: number) => {
  const start = v4(base) ?? 0;
  const size = 2 ** (32 - bits);
  return (value: number) => value >= start && value < start + size;
};

const blocked4 = [
  cidr4("0.0.0.0", 8), cidr4("10.0.0.0", 8), cidr4("100.64.0.0", 10), cidr4("127.0.0.0", 8),
  cidr4("169.254.0.0", 16), cidr4("172.16.0.0", 12), cidr4("192.0.0.0", 24), cidr4("192.0.2.0", 24),
  cidr4("192.88.99.0", 24), cidr4("192.168.0.0", 16), cidr4("198.18.0.0", 15), cidr4("198.51.100.0", 24),
  cidr4("203.0.113.0", 24), cidr4("224.0.0.0", 4), cidr4("240.0.0.0", 4),
];

/** Eight 16-bit groups, or undefined when the text is not an IPv6 address. Accepts an embedded IPv4 tail. */
function v6(address: string): number[] | undefined {
  let text = address.toLowerCase();
  if (text.startsWith("[") && text.endsWith("]")) text = text.slice(1, -1);
  if (text.includes("%")) return undefined;
  const tail = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (tail) {
    const value = v4(tail[2] ?? "");
    if (value === undefined) return undefined;
    text = (tail[1] ?? "") + Math.floor(value / 65_536).toString(16) + ":" + (value % 65_536).toString(16);
  }
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const read = (part: string) => part ? part.split(":") : [];
  const head = read(halves[0] ?? "");
  const rest = halves.length === 2 ? read(halves[1] ?? "") : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return undefined;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...rest];
  if (groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return undefined;
  return groups.map((group) => Number.parseInt(group, 16));
}

/** True for loopback, private, link-local, shared, documentation, multicast and every other non-public address. */
export function isBlockedAddress(address: string): boolean {
  const four = v4(address);
  if (four !== undefined) return blocked4.some((range) => range(four)) || four === 0xffffffff;
  const six = v6(address);
  if (!six) return true;
  const [a = 0, b = 0] = six;
  // Only global unicast (2000::/3) can be public. That alone excludes ::, ::1, IPv4-mapped and IPv4-compatible
  // forms (::ffff:0:0/96), NAT64 (64:ff9b::/96), unique local (fc00::/7), link-local (fe80::/10) and multicast.
  if ((a & 0xe000) !== 0x2000) return true;
  // Inside it: Teredo and the other IETF assignments (2001::/23), documentation (2001:db8::/32, 3fff::/20) and 6to4
  // (2002::/16), which embeds an IPv4 address that could be private.
  if (a === 0x2001 && b < 0x0200) return true;
  if (a === 0x2001 && b === 0x0db8) return true;
  if (a === 0x2002) return true;
  if (a === 0x3fff && b < 0x1000) return true;
  return false;
}

export function isBlockedHostname(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/\.$/, "");
  if (!name || name.length > 253) return true;
  if (isIP(name.replace(/^\[|\]$/g, ""))) return false;
  if (!name.includes(".")) return true;
  if (!/^[a-z0-9.-]+$/.test(name) || name.split(".").some((label) => !label || label.length > 63)) return true;
  return privateSuffixes.some((suffix) => name === suffix || name.endsWith("." + suffix));
}

export const strictPolicy: NetworkPolicy = Object.freeze({
  allowHost: (hostname: string) => !isBlockedHostname(hostname),
  allowAddress: (address: string) => !isBlockedAddress(address),
  // Public pages live on the standard ports. Anything else is far more often an admin panel or a local service.
  allowPort: (port: string, protocol: string) => port === "" || (protocol === "http:" ? port === "80" : port === "443"),
});

/** What the user reads when the guard refuses: the real cause, in Portuguese. */
export const blockedMessages = Object.freeze({
  scheme: "Recusei por segurança: só abro endereços http ou https.",
  credentials: "Recusei por segurança: a URL traz usuário ou senha embutidos.",
  address: "Recusei por segurança: endereço local ou privado (esta máquina, a rede interna ou os metadados da nuvem).",
  host: "Recusei por segurança: endereço local ou privado (um nome que só existe na rede interna).",
  resolved: "Recusei por segurança: o nome aponta para um endereço local ou privado.",
  port: "Recusei por segurança: porta fora do padrão (só abro as portas 80 e 443).",
});

/** Parses and checks a URL without touching the network. Throws BlockedUrlError with a Portuguese message. */
export function checkUrl(raw: string, policy: NetworkPolicy = strictPolicy): URL {
  if (typeof raw !== "string" || raw.length > maxUrlLength) throw new BlockedUrlError("length", "URL ausente ou longa demais.");
  let url: URL;
  try { url = new URL(raw.trim()); }
  catch { throw new BlockedUrlError("malformed", "URL inválida."); }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new BlockedUrlError("scheme", blockedMessages.scheme);
  if (url.username || url.password) throw new BlockedUrlError("credentials", blockedMessages.credentials);
  // The address before the port: "http://localhost:3030" is refused for being local, which is the real reason.
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) {
    if (!policy.allowAddress(host)) throw new BlockedUrlError("address", blockedMessages.address);
  } else if (!policy.allowHost(url.hostname)) {
    throw new BlockedUrlError("host", blockedMessages.host);
  }
  if (!policy.allowPort(url.port, url.protocol)) throw new BlockedUrlError("port", blockedMessages.port);
  url.hash = "";
  return url;
}

/** Checks every address a host resolved to. One private answer is enough to refuse the host. */
export function checkAddresses(addresses: readonly { address: string }[], policy: NetworkPolicy = strictPolicy): void {
  if (!addresses.length) throw new BlockedUrlError("address", "O nome não resolveu para nenhum endereço.");
  if (addresses.some(({ address }) => !policy.allowAddress(address))) {
    throw new BlockedUrlError("address", blockedMessages.resolved);
  }
}

/** The same URL with tracking parameters, the fragment and a trailing slash removed, for deduplication. */
export function canonicalUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|mc_|ref$|ref_src$)/i.test(key)) url.searchParams.delete(key);
    }
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, "");
    if (url.pathname.length > 1 && url.pathname.endsWith("/")) url.pathname = url.pathname.slice(0, -1);
    const text = url.toString();
    return url.pathname === "/" && !url.search ? text.replace(/\/$/, "") : text;
  } catch { return raw; }
}

export const domainOf = (raw: string) => { try { return new URL(raw).hostname.replace(/^www\./, ""); } catch { return "?"; } };
