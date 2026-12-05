// S1 (Sentinel create-company review): every IP throttle bucket keys IPv6 by its /64 and IPv4 by the address.
// IPv4-mapped IPv6 is treated as IPv4. Malformed input fails safe (does not throw; shares one invalid bucket so
// junk cannot be rotated to bypass a cap). No database.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import {
  companyCreateThrottleKeys,
  inviteThrottleKeys,
  loginThrottleKeys,
  sendThrottleKeys,
  throttleIpBucket,
  verifyThrottleKeys
} from "../src/lib/db/login-throttle";
import { twoFactorThrottleKeys } from "../src/lib/db/auth-throttle";

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

const a = "2001:db8:1:2::1";
const b = "2001:db8:1:2:abcd::5";
const c = "2001:DB8:1:2:0:0:0:ffff"; // same /64, different presentation
const other = "2001:db8:1:3::1";
const v4 = "203.0.113.1";
const v4b = "203.0.113.2";
const mapped = "::ffff:203.0.113.1";
const mappedHex = "::ffff:cb00:7101"; // 203.0.113.1 in hex

assert.equal(throttleIpBucket(a), throttleIpBucket(b), "two addresses in the same /64 share a bucket");
assert.equal(throttleIpBucket(a), throttleIpBucket(c), "same /64 after expansion and case-folding");
assert.notEqual(throttleIpBucket(a), throttleIpBucket(other), "a different /64 does not share the bucket");
assert.match(throttleIpBucket(a)!, /\/64$/, "the IPv6 bucket is a /64 prefix");

assert.equal(throttleIpBucket(v4), v4, "IPv4 stays the exact address");
assert.notEqual(throttleIpBucket(v4), throttleIpBucket(v4b), "distinct IPv4 addresses stay distinct");
assert.equal(loginThrottleKeys({ email: "a@example.invalid", ip: v4 }).ip, "i:" + sha(`v1|ip|${v4}`), "IPv4 login ip key is unchanged");
assert.equal(loginThrottleKeys({ email: "a@example.invalid", ip: v4 }).pair, "p:" + sha(`v2|a@example.invalid|${v4}`), "IPv4 login pair key is unchanged");
assert.equal(companyCreateThrottleKeys({ accountId: "acc", ip: v4 }).ip, "cci:" + sha(`v2|company-create|ip|${v4}`), "IPv4 cci: key is unchanged");

assert.equal(throttleIpBucket(mapped), v4, "IPv4-mapped IPv6 (::ffff:a.b.c.d) is the IPv4 address");
assert.equal(throttleIpBucket(mappedHex), v4, "IPv4-mapped IPv6 (hex form) is the IPv4 address");
assert.equal(loginThrottleKeys({ email: "a@example.invalid", ip: mapped }).ip, loginThrottleKeys({ email: "a@example.invalid", ip: v4 }).ip);
assert.equal(companyCreateThrottleKeys({ accountId: "acc", ip: mapped }).ip, companyCreateThrottleKeys({ accountId: "acc", ip: v4 }).ip);

assert.equal(throttleIpBucket(null), null);
assert.equal(throttleIpBucket(""), null);
assert.equal(throttleIpBucket("unknown"), null);
assert.equal(throttleIpBucket("-"), null);
assert.equal(loginThrottleKeys({ email: "a@example.invalid", ip: "unknown" }).ip, null);
assert.equal(companyCreateThrottleKeys({ accountId: "a", ip: "unknown" }).ip, null);

assert.doesNotThrow(() => throttleIpBucket("not-an-ip"));
assert.doesNotThrow(() => throttleIpBucket("999.999.999.999"));
assert.doesNotThrow(() => throttleIpBucket(":::"));
const invalid = throttleIpBucket("not-an-ip");
assert.ok(invalid, "malformed input still gets a bucket (fail closed: it cannot skip the IP cap)");
assert.equal(throttleIpBucket("not-an-ip"), throttleIpBucket("999.999.999.999"), "malformed values share one invalid bucket");
assert.notEqual(invalid, v4);
assert.notEqual(invalid, throttleIpBucket(a));

// Every IP-keyed helper uses the same bucket, including the login pair.
assert.equal(loginThrottleKeys({ email: "x@example.invalid", ip: a }).ip, loginThrottleKeys({ email: "x@example.invalid", ip: b }).ip);
assert.equal(loginThrottleKeys({ email: "x@example.invalid", ip: a }).pair, loginThrottleKeys({ email: "x@example.invalid", ip: b }).pair);
assert.notEqual(loginThrottleKeys({ email: "x@example.invalid", ip: a }).pair, loginThrottleKeys({ email: "x@example.invalid", ip: other }).pair);
assert.equal(companyCreateThrottleKeys({ accountId: "acc", ip: a }).ip, companyCreateThrottleKeys({ accountId: "acc", ip: b }).ip);
assert.notEqual(companyCreateThrottleKeys({ accountId: "acc", ip: a }).ip, companyCreateThrottleKeys({ accountId: "acc", ip: other }).ip);
assert.equal(sendThrottleKeys({ email: "x@example.invalid", ip: a }).ip, sendThrottleKeys({ email: "x@example.invalid", ip: b }).ip);
assert.equal(inviteThrottleKeys({ token: "tok", ip: a }).ip, inviteThrottleKeys({ token: "tok", ip: b }).ip);
assert.equal(verifyThrottleKeys({ accountId: "acc", ip: a }).ip, verifyThrottleKeys({ accountId: "acc", ip: b }).ip);

// F-CC8: the 2FA ti: bucket uses the same S1 IPv6 /64 helper.
const acc = "acc_fcc8";
assert.equal(twoFactorThrottleKeys({ accountId: acc, ip: a }).accountIp, twoFactorThrottleKeys({ accountId: acc, ip: b }).accountIp, "ti: shares the IPv6 /64");
assert.equal(twoFactorThrottleKeys({ accountId: acc, ip: a }).accountIp, twoFactorThrottleKeys({ accountId: acc, ip: c }).accountIp, "ti: same /64 after expansion");
assert.notEqual(twoFactorThrottleKeys({ accountId: acc, ip: a }).accountIp, twoFactorThrottleKeys({ accountId: acc, ip: other }).accountIp, "ti: a different /64 does not share the bucket");
assert.equal(twoFactorThrottleKeys({ accountId: acc, ip: v4 }).accountIp, twoFactorThrottleKeys({ accountId: acc, ip: mapped }).accountIp, "ti: mapped IPv6 is IPv4");
assert.notEqual(twoFactorThrottleKeys({ accountId: acc, ip: v4 }).accountIp, twoFactorThrottleKeys({ accountId: acc, ip: v4b }).accountIp, "ti: distinct IPv4 addresses stay distinct");
assert.equal(twoFactorThrottleKeys({ accountId: acc, ip: "unknown" }).accountIp, null, "no ti: key without a client IP");

console.log("throttle IP bucket passed: same /64 shares a bucket, different /64 does not, IPv4 unchanged, mapped IPv6 is IPv4, malformed fails safe, 2FA ti: uses the S1 helper");
