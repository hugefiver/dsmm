import { isIP } from "node:net";
import ipaddr from "ipaddr.js";

// Address classification and RFC 6052/7050 extraction adapted from DeepSeek's
// MIT-licensed dsh-v0.2.1-rc.2 web-fetch-http/src/network.ts.
// Copyright (c) 2026 DeepSeek. Full notice: ../docs/web-fetch-fakeip.md.

export interface AddressPolicyOptions {
  /** Additional local denies; never additional allows. */
  readonly denyCidrs?: readonly string[];
}

type ParsedAddress = ipaddr.IPv4 | ipaddr.IPv6;
type DeniedRange = [ParsedAddress, number];

export function stripIpv6Brackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}

function parseAddress(input: string): ParsedAddress | undefined {
  const address = stripIpv6Brackets(input);
  const family = isIP(address);
  if (address.includes("%") || family === 0) return undefined;
  // Preserve IPv4-compatible vs mapped bits: ipaddr's dotted-tail parser
  // normalizes ::a.b.c.d to ::ffff:a.b.c.d, unlike the actual destination.
  const normalized = family === 6
    ? stripIpv6Brackets(new URL(`http://[${address}]/`).hostname)
    : address;
  return ipaddr.parse(normalized);
}

function effectiveAddress(address: ParsedAddress): ParsedAddress {
  return address instanceof ipaddr.IPv6 && address.isIPv4MappedAddress()
    ? address.toIPv4Address()
    : address;
}

export function isFakeIpAddress(input: string): boolean {
  const parsed = parseAddress(input);
  if (parsed === undefined) return false;
  const address = effectiveAddress(parsed);
  const bytes = address.toByteArray();
  return address instanceof ipaddr.IPv4 && bytes[0] === 198 && bytes[1] === 18;
}

function isPublicAddress(address: ParsedAddress): boolean {
  const effective = effectiveAddress(address);
  // Deprecated IPv4-compatible IPv6 is not a pinnable IPv6 destination.
  if (effective instanceof ipaddr.IPv6 && effective.match(ipaddr.IPv6.parse("::"), 96)) return false;
  return effective.range() === "unicast";
}

function parseDeniedRange(input: string): DeniedRange {
  const [host, length, ...extra] = input.split("/");
  const parsed = parseAddress(host);
  if (parsed === undefined || extra.length !== 0 || (length !== undefined && !/^\d+$/.test(length))) {
    throw new TypeError("denyCidrs must contain IP addresses or CIDRs");
  }
  let bits = length === undefined ? (parsed.kind() === "ipv4" ? 32 : 128) : Number(length);
  if (bits < 0 || bits > (parsed.kind() === "ipv4" ? 32 : 128)) {
    throw new TypeError("invalid deny CIDR prefix length");
  }
  if (parsed instanceof ipaddr.IPv6 && parsed.isIPv4MappedAddress() && bits >= 96) {
    bits -= 96;
    return [parsed.toIPv4Address(), bits];
  }
  return [parsed, bits];
}

function isDenied(address: ParsedAddress, denied: readonly DeniedRange[]): boolean {
  const effective = effectiveAddress(address);
  // Test both representations so mapped CIDRs and ordinary IPv4 denies agree.
  const representations = [address, effective];
  if (effective instanceof ipaddr.IPv4) representations.push(effective.toIPv4MappedAddress());
  return denied.some(([range, bits]) => representations.some(candidate => {
    if (candidate instanceof ipaddr.IPv4 && range instanceof ipaddr.IPv4) return candidate.match(range, bits);
    if (candidate instanceof ipaddr.IPv6 && range instanceof ipaddr.IPv6) return candidate.match(range, bits);
    return false;
  }));
}

/** Local policy for literals and the complete DNS answer set. */
export class FakeIpAddressPolicy {
  private readonly denied: readonly DeniedRange[];

  constructor(options: AddressPolicyOptions = {}) {
    this.denied = (options.denyCidrs ?? []).map(parseDeniedRange);
  }

  get requiresLocalDeny(): boolean {
    return this.denied.length !== 0;
  }

  allows(input: string): boolean {
    const parsed = parseAddress(input);
    return parsed !== undefined && !isDenied(parsed, this.denied)
      && (isPublicAddress(parsed) || isFakeIpAddress(input));
  }

}
