import assert from "node:assert/strict";
import { test } from "node:test";
import { createSingleFlight } from "../src/in-flight.js";

const deferred = () => {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

test("identical concurrent work runs once and shares the result", async () => {
  const singleFlight = createSingleFlight();
  let runs = 0;
  const gate = deferred();
  const run = async () => {
    runs++;
    return gate.promise;
  };
  const first = singleFlight("same", run);
  const second = singleFlight("same", run);
  gate.resolve("shared");
  assert.equal(await first, "shared");
  assert.equal(await second, "shared");
  assert.equal(runs, 1);
});

test("different keys run separately and a settled key runs again", async () => {
  const singleFlight = createSingleFlight();
  let runs = 0;
  const run = async (value: string) => {
    runs++;
    return value;
  };
  assert.equal(await singleFlight("a", () => run("a")), "a");
  assert.equal(await singleFlight("b", () => run("b")), "b");
  assert.equal(await singleFlight("a", () => run("a again")), "a again");
  assert.equal(runs, 3);
});

test("a rejection reaches every caller and clears the key", async () => {
  const singleFlight = createSingleFlight();
  let runs = 0;
  const run = async () => {
    runs++;
    throw new Error("provider down");
  };
  const first = singleFlight("fail", run);
  const second = singleFlight("fail", run);
  await assert.rejects(first, /provider down/);
  await assert.rejects(second, /provider down/);
  await assert.rejects(singleFlight("fail", run), /provider down/);
  assert.equal(runs, 2);
});

test("separate single-flight instances do not collide on identical keys", async () => {
  const firstFlight = createSingleFlight();
  const secondFlight = createSingleFlight();
  const gateA = deferred();
  const gateB = deferred();
  const a = firstFlight("shared-key", () => gateA.promise);
  const b = secondFlight("shared-key", () => gateB.promise);
  gateA.resolve("from-a");
  gateB.resolve("from-b");
  assert.equal(await a, "from-a");
  assert.equal(await b, "from-b");
});

test("guarded runs beforeSpend and work once for concurrent cache misses", async () => {
  const singleFlight = createSingleFlight();
  let checkCalls = 0;
  let guardCalls = 0;
  let runCalls = 0;
  const gate = deferred();

  const invoke = () =>
    singleFlight.guarded("miss-key", {
      check: async () => {
        checkCalls++;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { hit: false };
      },
      beforeSpend: async () => {
        guardCalls++;
        await new Promise((resolve) => setTimeout(resolve, 10));
      },
      run: async () => {
        runCalls++;
        return gate.promise;
      },
    });

  const first = invoke();
  const second = invoke();
  await new Promise((resolve) => setTimeout(resolve, 40));
  gate.resolve("generated");

  assert.equal(await first, "generated");
  assert.equal(await second, "generated");
  assert.equal(checkCalls, 1);
  assert.equal(guardCalls, 1);
  assert.equal(runCalls, 1);
});

test("guarded serializes check() so a sibling sees the populated cache after a fast leader finishes", async () => {
  const singleFlight = createSingleFlight();
  let cachedValue: string | null = null;
  let guardCalls = 0;
  let runCalls = 0;

  const invoke = () =>
    singleFlight.guarded("fast-leader-key", {
      check: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return cachedValue !== null
          ? { hit: true, value: cachedValue }
          : { hit: false };
      },
      beforeSpend: async () => {
        guardCalls++;
      },
      run: async () => {
        runCalls++;
        cachedValue = "populated";
        return "populated";
      },
    });

  const [first, second] = await Promise.all([invoke(), invoke()]);
  assert.equal(first, "populated");
  assert.equal(second, "populated");
  assert.equal(guardCalls, 1);
  assert.equal(runCalls, 1);
});

test("guarded skips beforeSpend on cache hits and prevents a refused leader from poisoning siblings", async () => {
  const singleFlight = createSingleFlight();
  let guardCalls = 0;
  let runCalls = 0;

  const hit = await singleFlight.guarded("hit-key", {
    check: async () => ({ hit: true, value: "cached" }),
    beforeSpend: async () => {
      guardCalls++;
    },
    run: async () => {
      runCalls++;
      return "fresh";
    },
  });
  assert.equal(hit, "cached");
  assert.equal(guardCalls, 0);
  assert.equal(runCalls, 0);

  let siblingGuards = 0;
  const capped = singleFlight.guarded("race-key", {
    check: async () => ({ hit: false }),
    beforeSpend: async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      throw new Error("quota_refused");
    },
    run: async () => {
      runCalls++;
      return "bad";
    },
  });
  const uncapped = singleFlight.guarded("race-key", {
    check: async () => ({ hit: false }),
    beforeSpend: async () => {
      siblingGuards++;
    },
    run: async () => {
      runCalls++;
      return "ok";
    },
  });

  await assert.rejects(capped, /quota_refused/);
  assert.equal(await uncapped, "ok");
  assert.equal(siblingGuards, 1);
  assert.equal(runCalls, 1);
});
