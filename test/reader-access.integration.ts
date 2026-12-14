import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DELETE as accessDelete,
  POST as accessPost,
} from "../app/api/access/route.js";
import {
  authorizeMcpRequest,
  issueInvite as issueMcpInvite,
} from "../src/mcp/auth.js";
import {
  authorizeReaderSession,
  issueReaderInvite,
  listReaderInvites,
  revokeReaderInvite,
  verifyReaderInviteCode,
} from "../src/reader/access.js";
import { READER_INVITE_COOKIE } from "../src/reader/access-policy.js";
import { isolatedDatabase } from "./dip-test-db.js";

test("reader invites are hashed, listable without secrets, individually revocable, and isolated from MCP tokens", async () => {
  const prisma = await isolatedDatabase();
  try {
    const first = await issueReaderInvite(prisma, "Friend A", {
      dailyLimit: 12,
    });
    const second = await issueReaderInvite(prisma, "Friend B");

    const stored = await prisma.readerInvite.findUniqueOrThrow({
      where: { id: first.id },
    });
    assert.equal(stored.label, "Friend A");
    assert.equal(stored.dailyLimit, 12);
    assert.notEqual(stored.verifier, first.token);
    assert.equal(JSON.stringify(stored).includes(first.token), false);

    const listed = await listReaderInvites(prisma);
    assert.equal(listed.length, 2);
    assert.equal(JSON.stringify(listed).includes(first.token), false);
    assert.equal(JSON.stringify(listed).includes(stored.verifier), false);
    const listedFirst = listed.find((item) => item.id === first.id);
    assert.ok(listedFirst);
    assert.equal(listedFirst.status, "active");
    assert.equal(listedFirst.effectiveDailyLimit, 12);
    assert.equal(listedFirst.questionsToday, 0);

    // Valid invite authenticates deployed host and updates lastUsedAt.
    const verified = await verifyReaderInviteCode(prisma, first.token);
    assert.equal(verified.valid, true);
    const allowed = await authorizeReaderSession(
      prisma,
      new Headers({
        host: "preview.example.org",
        cookie: `${READER_INVITE_COOKIE}=${first.token}`,
      }),
      { mode: "auto" },
    );
    assert.equal(allowed.status, "allowed");
    assert.equal(allowed.inviteId, first.id);

    const refreshed = await prisma.readerInvite.findUniqueOrThrow({
      where: { id: first.id },
    });
    assert.ok(refreshed.lastUsedAt);

    // Localhost auto mode bypasses invite requirement; explicit invite mode enforces it.
    const localAuto = await authorizeReaderSession(
      prisma,
      new Headers({ host: "127.0.0.1:3000" }),
      { mode: "auto" },
    );
    assert.equal(localAuto.status, "allowed");
    assert.equal(localAuto.inviteId, null);

    const localForced = await authorizeReaderSession(
      prisma,
      new Headers({ host: "127.0.0.1:3000" }),
      { mode: "invite" },
    );
    assert.equal(localForced.status, "unauthorized");

    // Revocation takes effect immediately without affecting other invites.
    assert.equal(await revokeReaderInvite(prisma, first.id), true);
    assert.equal(await revokeReaderInvite(prisma, first.id), false);

    const revokedVerify = await verifyReaderInviteCode(prisma, first.token);
    assert.equal(revokedVerify.valid, false);
    const revokedSession = await authorizeReaderSession(
      prisma,
      new Headers({
        host: "preview.example.org",
        cookie: `${READER_INVITE_COOKIE}=${first.token}`,
      }),
      { mode: "auto" },
    );
    assert.equal(revokedSession.status, "unauthorized");

    const stillActive = await authorizeReaderSession(
      prisma,
      new Headers({
        host: "preview.example.org",
        cookie: `${READER_INVITE_COOKIE}=${second.token}`,
      }),
      { mode: "auto" },
    );
    assert.equal(stillActive.status, "allowed");
    assert.equal(stillActive.inviteId, second.id);

    // MCP tokens and reader invites never cross-authorize.
    const mcpInvite = await issueMcpInvite(prisma, "MCP agent");
    const mcpAsReader = await authorizeReaderSession(
      prisma,
      new Headers({
        host: "preview.example.org",
        cookie: `${READER_INVITE_COOKIE}=${mcpInvite.token}`,
      }),
      { mode: "auto" },
    );
    assert.equal(mcpAsReader.status, "unauthorized");
    assert.equal(
      await authorizeMcpRequest(prisma, `Bearer ${second.token}`),
      401,
    );

    // /api/access JSON unlock, form unlock with safe next, sign-out, and invalid rejection.
    const jsonUnlock = await accessPost(
      new Request("https://klarantwort.onrender.com/api/access", {
        method: "POST",
        headers: {
          host: "klarantwort.onrender.com",
          origin: "https://klarantwort.onrender.com",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          code: second.token,
          next: "/ask?q=grid+charges&l=en",
        }),
      }),
    );
    assert.equal(jsonUnlock.status, 200);
    const jsonCookie = jsonUnlock.headers.get("set-cookie") ?? "";
    assert.ok(jsonCookie.includes(`${READER_INVITE_COOKIE}=${second.token}`));
    assert.ok(jsonCookie.includes("HttpOnly"));
    assert.ok(jsonCookie.includes("Secure"));
    assert.deepEqual(await jsonUnlock.json(), {
      kind: "authorized",
      next: "/ask?q=grid+charges&l=en",
    });

    // Form POST with unsafe external next redirects safely to "/".
    const formUnlock = await accessPost(
      new Request("https://klarantwort.onrender.com/api/access", {
        method: "POST",
        headers: {
          host: "klarantwort.onrender.com",
          origin: "https://klarantwort.onrender.com",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          code: second.token,
          next: "https://evil.example/steal",
        }),
      }),
    );
    assert.equal(formUnlock.status, 303);
    assert.equal(formUnlock.headers.get("location"), "/");
    assert.ok(
      (formUnlock.headers.get("set-cookie") ?? "").includes(
        `${READER_INVITE_COOKIE}=${second.token}`,
      ),
    );

    // Revoked invite fails with 401 (JSON) and 303 ?error=invalid (form).
    const revokedJson = await accessPost(
      new Request("https://klarantwort.onrender.com/api/access", {
        method: "POST",
        headers: {
          host: "klarantwort.onrender.com",
          origin: "https://klarantwort.onrender.com",
          "content-type": "application/json",
        },
        body: JSON.stringify({ code: first.token }),
      }),
    );
    assert.equal(revokedJson.status, 401);

    const revokedForm = await accessPost(
      new Request("https://klarantwort.onrender.com/api/access", {
        method: "POST",
        headers: {
          host: "klarantwort.onrender.com",
          origin: "https://klarantwort.onrender.com",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          code: first.token,
          next: "/ask?q=test",
        }),
      }),
    );
    assert.equal(revokedForm.status, 303);
    assert.equal(
      revokedForm.headers.get("location"),
      "/access?error=invalid&next=%2Fask%3Fq%3Dtest",
    );

    // Form sign-out clears the session cookie and redirects to /access.
    const formSignOut = await accessPost(
      new Request("https://klarantwort.onrender.com/api/access", {
        method: "POST",
        headers: {
          host: "klarantwort.onrender.com",
          origin: "https://klarantwort.onrender.com",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ intent: "signout" }),
      }),
    );
    assert.equal(formSignOut.status, 303);
    assert.equal(formSignOut.headers.get("location"), "/access");
    assert.ok(
      (formSignOut.headers.get("set-cookie") ?? "").includes("Max-Age=0"),
    );

    // DELETE clears the session cookie.
    const signedOut = await accessDelete(
      new Request("https://klarantwort.onrender.com/api/access", {
        method: "DELETE",
        headers: {
          host: "klarantwort.onrender.com",
          origin: "https://klarantwort.onrender.com",
        },
      }),
    );
    assert.equal(signedOut.status, 200);
    assert.ok(
      (signedOut.headers.get("set-cookie") ?? "").includes("Max-Age=0"),
    );
  } finally {
    await prisma.$disconnect();
  }
});
