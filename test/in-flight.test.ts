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
