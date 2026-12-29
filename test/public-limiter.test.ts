import assert from "node:assert/strict";
import { test } from "node:test";
import { readerRateLimitErrorJson } from "../src/reader/access-policy.js";
import {
  extractClientKey,
  normalizeClientIp,
  readTrustedProxyMode,
} from "../src/reader/client-identity.js";
import {
  createPublicClientLimiter,
  readPublicClientLimits,
} from "../src/reader/public-limiter.js";

test("readTrustedProxyMode defaults to traefik and accepts traefik, cloudflare, and none", () => {
  assert.equal(readTrustedProxyMode({}), "traefik");
  assert.equal(
    readTrustedProxyMode({ READER_TRUSTED_PROXY_MODE: "traefik" }),
    "traefik",
  );
  assert.equal(
    readTrustedProxyMode({ READER_TRUSTED_PROXY_MODE: " CLOUDFLARE " }),
    "cloudflare",
  );
  assert.equal(
    readTrustedProxyMode({ READER_TRUSTED_PROXY_MODE: "None" }),
    "none",
  );
  assert.equal(
    readTrustedProxyMode({ READER_TRUSTED_PROXY_MODE: "nginx" }),
    "traefik",
  );
});

test("normalizeClientIp canonicalizes IPv4, IPv4-mapped IPv6, IPv6 /64 prefixes, and fails closed", () => {
  assert.equal(normalizeClientIp("203.0.113.5"), "203.0.113.5");
  assert.equal(normalizeClientIp(" 203.0.113.5:443 "), "203.0.113.5");
  assert.equal(normalizeClientIp("203.0.113.5:65536"), "unknown");
  assert.equal(normalizeClientIp("203.0.113.999"), "unknown");

  assert.equal(
    normalizeClientIp("[2001:db8:abcd:12::1]:8443"),
    "2001:0db8:abcd:0012::/64",
  );
  assert.equal(
    normalizeClientIp("[2001:db8:abcd:12::1]"),
    "2001:0db8:abcd:0012::/64",
  );
  assert.equal(normalizeClientIp("[2001:db8:abcd:12::1]:99999"), "unknown");
  assert.equal(normalizeClientIp("[not-an-ip]:443"), "unknown");

  // IPv4-mapped IPv6 (dotted, uppercase, hex, and expanded) collapse to IPv4.
  assert.equal(normalizeClientIp("::ffff:203.0.113.5"), "203.0.113.5");
  assert.equal(normalizeClientIp("::FFFF:203.0.113.5"), "203.0.113.5");
  assert.equal(normalizeClientIp("::ffff:cb00:7105"), "203.0.113.5");
  assert.equal(normalizeClientIp("0:0:0:0:0:ffff:cb00:7105"), "203.0.113.5");

  // Rotating host addresses within one /64 share one canonical bucket.
  const first = normalizeClientIp("2001:db8:abcd:12::1");
  const second = normalizeClientIp("2001:0DB8:ABCD:0012:ffff:1234:5678:9abc");
  const differentSubnet = normalizeClientIp("2001:db8:abcd:13::1");
  assert.equal(first, "2001:0db8:abcd:0012::/64");
  assert.equal(second, first);
  assert.equal(differentSubnet, "2001:0db8:abcd:0013::/64");

  assert.equal(normalizeClientIp("::1"), "0000:0000:0000:0000::/64");
  assert.equal(normalizeClientIp("::"), "0000:0000:0000:0000::/64");
  assert.equal(
    normalizeClientIp("64:ff9b::192.0.2.33"),
    "0064:ff9b:0000:0000::/64",
  );

  for (const malformed of [
    "",
    "   ",
    null,
    undefined,
    "not-an-ip",
    "fe80::1%eth0",
    "2001:db8:::1",
    "1.2.3",
  ]) {
    assert.equal(normalizeClientIp(malformed), "unknown", String(malformed));
  }
});

test("extractClientKey honors READER_TRUSTED_PROXY_MODE and ignores spoofed headers", () => {
  // Traefik (default): rightmost XFF, ignores spoofed leftmost & CF-Connecting-IP.
  assert.equal(
    extractClientKey(
      new Headers({
        "x-forwarded-for": "198.51.100.1, 203.0.113.9",
        "cf-connecting-ip": "192.0.2.77",
      }),
      {},
    ),
    "203.0.113.9",
  );
  assert.equal(
    extractClientKey(
      new Headers({
        "x-real-ip": "::ffff:203.0.113.7",
        "cf-connecting-ip": "192.0.2.77",
      }),
      { READER_TRUSTED_PROXY_MODE: "traefik" },
    ),
    "203.0.113.7",
  );
  assert.equal(
    extractClientKey(
      new Headers({
        "cf-connecting-ip": "192.0.2.77",
        host: "klarantwort.app",
      }),
      { READER_TRUSTED_PROXY_MODE: "traefik" },
    ),
    "unknown",
  );

  // Cloudflare: trusts CF-Connecting-IP, falls back to rightmost XFF / X-Real-IP when absent.
  assert.equal(
    extractClientKey(
      new Headers({
        "cf-connecting-ip": "2001:db8:1:2::dead:beef",
        "x-forwarded-for": "198.51.100.1, 203.0.113.9",
      }),
      { READER_TRUSTED_PROXY_MODE: "cloudflare" },
    ),
    "2001:0db8:0001:0002::/64",
  );
  assert.equal(
    extractClientKey(
      new Headers({
        "x-forwarded-for": "198.51.100.1, 203.0.113.9",
      }),
      { READER_TRUSTED_PROXY_MODE: "cloudflare" },
    ),
    "203.0.113.9",
  );
  // Malformed CF-Connecting-IP fails closed to "unknown" rather than falling back.
  assert.equal(
    extractClientKey(
      new Headers({
        "cf-connecting-ip": "not-an-ip",
        "x-forwarded-for": "203.0.113.9",
      }),
      { READER_TRUSTED_PROXY_MODE: "cloudflare" },
    ),
    "unknown",
  );

  // none mode always returns "local".
  assert.equal(
    extractClientKey(
      new Headers({
        "x-forwarded-for": "203.0.113.9",
        "cf-connecting-ip": "192.0.2.77",
      }),
      { READER_TRUSTED_PROXY_MODE: "none" },
    ),
    "local",
  );

  // Missing headers: loopback -> "local", non-local -> "unknown".
  assert.equal(
    extractClientKey(new Headers({ host: "127.0.0.1:3000" }), {}),
    "local",
  );
  assert.equal(
    extractClientKey(new Headers({ host: "klarantwort.app" }), {}),
    "unknown",
  );
});

test("readPublicClientLimits uses defaults and falls back on invalid values", () => {
  assert.deepEqual(readPublicClientLimits({}), {
    burstLimitPerMinute: 10,
    dailyLimit: 20,
    maxConcurrent: 2,
  });
  assert.deepEqual(
    readPublicClientLimits({
      READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "15",
      READER_PUBLIC_DAILY_LIMIT: "40",
      READER_PUBLIC_MAX_CONCURRENT_PER_CLIENT: "3",
    }),
    { burstLimitPerMinute: 15, dailyLimit: 40, maxConcurrent: 3 },
  );
  assert.deepEqual(
    readPublicClientLimits({
      READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "0",
      READER_PUBLIC_DAILY_LIMIT: "abc",
      READER_PUBLIC_MAX_CONCURRENT_PER_CLIENT: "99999",
    }),
    { burstLimitPerMinute: 10, dailyLimit: 20, maxConcurrent: 2 },
  );
});

test("createPublicClientLimiter enforces burst Retry-After, monotonic personal daily rollover, and idempotent refundDaily", () => {
  const limiter = createPublicClientLimiter({ windowMs: 60_000, maxKeys: 3 });
  const limits = {
    burstLimitPerMinute: 2,
    dailyLimit: 2,
    maxConcurrent: 4,
  };

  // Burst window allows 2 then refuses with accurate Retry-After seconds.
  const first = limiter.tryAdmit("ip-a", {
    nowMs: 10_000,
    today: "2026-12-28",
    consume: "burst",
    limits,
  });
  assert.equal(first.allowed, true);
  if (first.allowed) first.release();

  const second = limiter.tryAdmit("ip-a", {
    nowMs: 15_000,
    today: "2026-12-28",
    consume: "burst",
    limits,
  });
  assert.equal(second.allowed, true);
  if (second.allowed) second.release();

  const burstBlocked = limiter.tryAdmit("ip-a", {
    nowMs: 25_000,
    today: "2026-12-28",
    consume: "burst",
    limits,
  });
  assert.deepEqual(burstBlocked, {
    allowed: false,
    scope: "public_burst",
    reason: "burst",
    retryAfterSeconds: 45,
  });

  // After burst window expires, personal daily cap enforces 2 questions and
  // also refuses consume: "burst" once exhausted.
  const q1 = limiter.tryAdmit("ip-a", {
    nowMs: 70_000,
    today: "2026-12-28",
    consume: "question",
    limits,
  });
  assert.equal(q1.allowed, true);
  if (q1.allowed) q1.release();
  assert.equal(limiter.getDailyUsed("ip-a", "2026-12-28"), 1);

  // refundDaily is idempotent.
  const qRefund = limiter.tryAdmit("ip-a", {
    nowMs: 71_000,
    today: "2026-12-28",
    consume: "question",
    limits,
  });
  assert.equal(qRefund.allowed, true);
  if (qRefund.allowed) {
    qRefund.refundDaily();
    qRefund.refundDaily();
    qRefund.release();
  }
  assert.equal(limiter.getDailyUsed("ip-a", "2026-12-28"), 1);

  const q2 = limiter.tryAdmit("ip-a", {
    nowMs: 131_000,
    today: "2026-12-28",
    consume: "question",
    limits,
  });
  assert.equal(q2.allowed, true);
  if (q2.allowed) q2.release();
  assert.equal(limiter.getDailyUsed("ip-a", "2026-12-28"), 2);

  assert.deepEqual(
    limiter.tryAdmit("ip-a", {
      nowMs: 192_000,
      today: "2026-12-28",
      consume: "burst",
      limits,
    }),
    { allowed: false, scope: "public_daily", reason: "personal_daily" },
  );

  // Backward day clock skew does NOT reset a newer day's counter.
  assert.equal(limiter.getDailyUsed("ip-a", "2026-12-27"), 2);
  assert.deepEqual(
    limiter.tryAdmit("ip-a", {
      nowMs: 193_000,
      today: "2026-12-27",
      consume: "question",
      limits,
    }),
    { allowed: false, scope: "public_daily", reason: "personal_daily" },
  );

  // Next UTC day resets personal daily counter.
  assert.equal(limiter.getDailyUsed("ip-a", "2026-12-29"), 0);
  const nextDay = limiter.tryAdmit("ip-a", {
    nowMs: 194_000,
    today: "2026-12-29",
    consume: "question",
    limits,
  });
  assert.equal(nextDay.allowed, true);
  if (nextDay.allowed) nextDay.release();
  assert.equal(limiter.getDailyUsed("ip-a", "2026-12-29"), 1);

  // Backward clock jump in burst window resets cleanly.
  const skewedBurst = limiter.tryAdmit("ip-skew", {
    nowMs: 50_000,
    today: "2026-12-29",
    consume: "burst",
    limits: { burstLimitPerMinute: 1, dailyLimit: 5, maxConcurrent: 2 },
  });
  assert.equal(skewedBurst.allowed, true);
  if (skewedBurst.allowed) skewedBurst.release();
  const afterSkew = limiter.tryAdmit("ip-skew", {
    nowMs: 10_000,
    today: "2026-12-29",
    consume: "burst",
    limits: { burstLimitPerMinute: 1, dailyLimit: 5, maxConcurrent: 2 },
  });
  assert.equal(afterSkew.allowed, true);
  if (afterSkew.allowed) afterSkew.release();
});

test("createPublicClientLimiter enforces concurrency cap, idempotent release, stale-lease expiry, and FIFO key eviction", () => {
  const limiter = createPublicClientLimiter({
    windowMs: 60_000,
    maxKeys: 3,
    maxLeaseMs: 10_000,
    concurrencyRetryAfterSeconds: 7,
  });
  const limits = {
    burstLimitPerMinute: 10,
    dailyLimit: 10,
    maxConcurrent: 1,
  };

  const hold1 = limiter.tryAdmit("c1", {
    nowMs: 1_000,
    today: "2026-12-28",
    consume: "burst",
    limits,
  });
  assert.equal(hold1.allowed, true);
  assert.deepEqual(
    limiter.tryAdmit("c1", {
      nowMs: 1_001,
      today: "2026-12-28",
      consume: "burst",
      limits,
    }),
    {
      allowed: false,
      scope: "public_concurrency",
      reason: "concurrency",
      retryAfterSeconds: 7,
    },
  );

  // Fill remaining concurrency slots up to maxKeys=3; 4th distinct key fails closed.
  const hold2 = limiter.tryAdmit("c2", {
    nowMs: 1_002,
    today: "2026-12-28",
    consume: "burst",
    limits,
  });
  const hold3 = limiter.tryAdmit("c3", {
    nowMs: 1_003,
    today: "2026-12-28",
    consume: "burst",
    limits,
  });
  assert.equal(hold2.allowed, true);
  assert.equal(hold3.allowed, true);
  assert.deepEqual(
    limiter.tryAdmit("c4", {
      nowMs: 1_004,
      today: "2026-12-28",
      consume: "burst",
      limits,
    }),
    {
      allowed: false,
      scope: "public_concurrency",
      reason: "concurrency",
      retryAfterSeconds: 7,
    },
  );

  // Double-releasing hold1 is idempotent and does not affect newer leases.
  if (hold1.allowed) {
    hold1.release();
    hold1.release();
  }
  const hold1b = limiter.tryAdmit("c1", {
    nowMs: 1_005,
    today: "2026-12-28",
    consume: "burst",
    limits,
  });
  assert.equal(hold1b.allowed, true);

  // Stale leases expire after maxLeaseMs, freeing keys without evicting active ones.
  const afterLeaseExpiry = limiter.tryAdmit("c4", {
    nowMs: 20_000,
    today: "2026-12-28",
    consume: "burst",
    limits,
  });
  assert.equal(afterLeaseExpiry.allowed, true);
  if (afterLeaseExpiry.allowed) afterLeaseExpiry.release();
  if (hold1b.allowed) hold1b.release();
  if (hold2.allowed) hold2.release();
  if (hold3.allowed) hold3.release();

  // FIFO eviction on burst and daily maps keeps active throttled keys intact.
  const fifo = createPublicClientLimiter({ windowMs: 60_000, maxKeys: 3 });
  const fifoLimits = {
    burstLimitPerMinute: 1,
    dailyLimit: 1,
    maxConcurrent: 2,
  };
  const oldest = fifo.tryAdmit("oldest", {
    nowMs: 1_000,
    today: "2026-12-28",
    consume: "question",
    limits: fifoLimits,
  });
  if (oldest.allowed) oldest.release();
  const attacker = fifo.tryAdmit("attacker", {
    nowMs: 1_001,
    today: "2026-12-28",
    consume: "question",
    limits: fifoLimits,
  });
  if (attacker.allowed) attacker.release();
  const third = fifo.tryAdmit("third", {
    nowMs: 1_002,
    today: "2026-12-28",
    consume: "question",
    limits: fifoLimits,
  });
  if (third.allowed) third.release();
  const fourth = fifo.tryAdmit("fourth", {
    nowMs: 1_003,
    today: "2026-12-28",
    consume: "question",
    limits: fifoLimits,
  });
  if (fourth.allowed) fourth.release();

  assert.equal(fifo.getDailyUsed("oldest", "2026-12-28"), 0);
  assert.equal(fifo.getDailyUsed("attacker", "2026-12-28"), 1);
  assert.deepEqual(
    fifo.tryAdmit("attacker", {
      nowMs: 1_004,
      today: "2026-12-28",
      consume: "question",
      limits: fifoLimits,
    }),
    { allowed: false, scope: "public_daily", reason: "personal_daily" },
  );
});

test("createPublicClientLimiter question_upgrade skips burst and concurrency while enforcing and refunding personal daily quota", () => {
  const limiter = createPublicClientLimiter({ windowMs: 60_000, maxKeys: 4 });
  const limits = {
    burstLimitPerMinute: 1,
    dailyLimit: 2,
    maxConcurrent: 1,
  };

  // Initial burst admission occupies both the 1/min burst and 1 concurrency slot.
  const pre = limiter.tryAdmit("u1", {
    nowMs: 1_000,
    today: "2026-12-28",
    consume: "burst",
    limits,
  });
  assert.equal(pre.allowed, true);

  // question_upgrade succeeds without touching burst or concurrency.
  const u1 = limiter.tryAdmit("u1", {
    nowMs: 1_001,
    today: "2026-12-28",
    consume: "question_upgrade",
    limits,
  });
  assert.equal(u1.allowed, true);
  assert.equal(limiter.getDailyUsed("u1", "2026-12-28"), 1);

  // Refunding the upgrade rolls back daily quota cleanly.
  if (u1.allowed) {
    u1.refundDaily();
    u1.refundDaily();
  }
  assert.equal(limiter.getDailyUsed("u1", "2026-12-28"), 0);

  const u2 = limiter.tryAdmit("u1", {
    nowMs: 1_002,
    today: "2026-12-28",
    consume: "question_upgrade",
    limits,
  });
  const u3 = limiter.tryAdmit("u1", {
    nowMs: 1_003,
    today: "2026-12-28",
    consume: "question_upgrade",
    limits,
  });
  assert.equal(u2.allowed, true);
  assert.equal(u3.allowed, true);
  assert.deepEqual(
    limiter.tryAdmit("u1", {
      nowMs: 1_004,
      today: "2026-12-28",
      consume: "question_upgrade",
      limits,
    }),
    { allowed: false, scope: "public_daily", reason: "personal_daily" },
  );

  // Original concurrency lease is still held until released.
  assert.deepEqual(
    limiter.tryAdmit("u1", {
      nowMs: 65_000,
      today: "2026-12-28",
      consume: "burst",
      limits,
    }),
    {
      allowed: false,
      scope: "public_concurrency",
      reason: "concurrency",
      retryAfterSeconds: 5,
    },
  );
  if (pre.allowed) pre.release();
});

test("readerRateLimitErrorJson emits distinct safe reasons without digits or preview/global wording", () => {
  const reasons = [
    "burst",
    "concurrency",
    "personal_daily",
    "capacity",
  ] as const;
  const messages = new Set<string>();
  for (const reason of reasons) {
    const { status, body } = readerRateLimitErrorJson(reason);
    assert.equal(status, 429, reason);
    assert.equal(body.error.code, "rate_limited", reason);
    assert.equal(body.error.reason, reason);
    assert.doesNotMatch(body.error.message, /preview|vorschau|global/i, reason);
    assert.doesNotMatch(body.error.message, /\d/, reason);
    messages.add(body.error.message);
  }
  assert.equal(messages.size, reasons.length);
});

test("upfront admission enforces burst and concurrency without checking or mutating daily quota, and tryClaimDaily enforces personal cap", () => {
  const limiter = createPublicClientLimiter();
  const limits = {
    burstLimitPerMinute: 2,
    dailyLimit: 1,
    maxConcurrent: 1,
  };

  // Exhaust personal daily quota.
  const firstClaim = limiter.tryClaimDaily("u-cache", {
    today: "2026-12-28",
    limits,
  });
  assert.equal(firstClaim.allowed, true);
  assert.equal(limiter.getDailyUsed("u-cache", "2026-12-28"), 1);
  assert.deepEqual(
    limiter.tryClaimDaily("u-cache", { today: "2026-12-28", limits }),
    { allowed: false, scope: "public_daily", reason: "personal_daily" },
  );

  // Upfront admission still allows a cached request despite dailyLimit=0 left.
  const a1 = limiter.tryAdmit("u-cache", {
    nowMs: 1_000,
    today: "2026-12-28",
    consume: "upfront",
    limits,
  });
  assert.equal(a1.allowed, true);
  assert.equal(limiter.getDailyUsed("u-cache", "2026-12-28"), 1);

  // Concurrency still applies to upfront admission.
  assert.deepEqual(
    limiter.tryAdmit("u-cache", {
      nowMs: 1_001,
      today: "2026-12-28",
      consume: "upfront",
      limits,
    }),
    {
      allowed: false,
      scope: "public_concurrency",
      reason: "concurrency",
      retryAfterSeconds: 5,
    },
  );
  if (a1.allowed) a1.release();

  // Burst limit still applies to upfront admission.
  const a2 = limiter.tryAdmit("u-cache", {
    nowMs: 1_002,
    today: "2026-12-28",
    consume: "upfront",
    limits,
  });
  assert.equal(a2.allowed, true);
  if (a2.allowed) a2.release();

  const blockedBurst = limiter.tryAdmit("u-cache", {
    nowMs: 1_003,
    today: "2026-12-28",
    consume: "upfront",
    limits,
  });
  assert.equal(blockedBurst.allowed, false);
  if (!blockedBurst.allowed) {
    assert.equal(blockedBurst.reason, "burst");
  }

  // Refunding a daily claim restores the slot idempotently.
  if (firstClaim.allowed) {
    firstClaim.refundDaily();
    firstClaim.refundDaily();
  }
  assert.equal(limiter.getDailyUsed("u-cache", "2026-12-28"), 0);
});
