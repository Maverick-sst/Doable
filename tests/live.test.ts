import { afterEach, expect, test } from "bun:test";
import {
  liveUpdatesHealth,
  noteWrite,
  runInProject,
  subscribeToProject,
} from "@/src/runtime/live";

const configured = process.env.REDIS_URL;
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(() => {
  if (configured) process.env.REDIS_URL = configured;
  else delete process.env.REDIS_URL;
});

test("without Redis nothing is published and pages are told to poll", async () => {
  delete process.env.REDIS_URL;
  await runInProject("p1", async () => noteWrite());
  expect(await subscribeToProject("p1", () => undefined)).toBeNull();
  expect(await liveUpdatesHealth()).toBe("off");
});

// Runs where REDIS_URL names a disposable Redis, as in CI.
test.skipIf(!configured)("a burst of writes reaches only its own project, once or twice", async () => {
  const heard = { mine: 0, other: 0, left: 0 };
  const mine = `mine-${process.pid}`;
  await subscribeToProject(mine, () => (heard.mine += 1));
  await subscribeToProject(`other-${process.pid}`, () => (heard.other += 1));
  const leave = await subscribeToProject(mine, () => (heard.left += 1));
  await leave?.();

  await runInProject(mine, async () => {
    for (let index = 0; index < 50; index += 1) noteWrite();
  });
  noteWrite(); // Outside any project.
  await wait(400);
  expect(heard).toEqual({ mine: 1, other: 0, left: 0 });
  // Once more for a transaction that was still open.
  await wait(1_000);
  expect(heard).toEqual({ mine: 2, other: 0, left: 0 });
});
