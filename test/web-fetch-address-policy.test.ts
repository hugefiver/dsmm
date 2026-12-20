import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeIpAddressPolicy, isFakeIpAddress, stripIpv6Brackets } from "../src/web-fetch-address-policy.ts";

test("only public unicast and exact Fake-IP /16 are allowed", () => {
  const policy = new FakeIpAddressPolicy();
  for (const address of ["198.18.0.0", "198.18.0.1", "198.18.255.255", "::ffff:198.18.0.0", "::ffff:c612:ffff"]) {
    assert.equal(isFakeIpAddress(address), true, address);
    assert.equal(policy.allows(address), true, address);
  }
  for (const address of ["198.19.0.0", "127.0.0.1", "10.0.0.1", "192.168.1.1", "::1", "fc00::1", "fe80::1", "bad"]) {
    assert.equal(policy.allows(address), false, address);
  }
  for (const address of ["8.8.8.8", "198.17.255.255", "198.20.0.0", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
    assert.equal(policy.allows(address), true, address);
  }
});

test("explicit CIDR denies override public and Fake-IP addresses", () => {
  const policy = new FakeIpAddressPolicy({ denyCidrs: ["198.18.0.1/32", "8.8.8.0/24"] });
  assert.equal(policy.allows("198.18.0.1"), false);
  assert.equal(policy.allows("::ffff:198.18.0.1"), false);
  assert.equal(policy.allows("8.8.8.8"), false);
  assert.equal(policy.allows("1.1.1.1"), true);
});

test("IPv6 brackets are stripped only for bracketed literals", () => {
  assert.equal(stripIpv6Brackets("[::1]"), "::1");
  assert.equal(stripIpv6Brackets("example.invalid"), "example.invalid");
});
