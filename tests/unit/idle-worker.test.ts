import { IdleWorker } from "../../src/worker/idle-worker";

const settle = async () => {
  for (let index = 0; index < 12; index++) await Promise.resolve();
};
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

function fixture() {
  const hooks = {
    start: jest.fn().mockResolvedValue(undefined),
    pause: jest.fn().mockResolvedValue(undefined),
    check: jest.fn().mockResolvedValue({ busy: false }),
    onError: jest.fn(),
    onIdle: jest.fn().mockResolvedValue(undefined),
  };
  return { hooks, worker: new IdleWorker(hooks) };
}

test("empty queues have no periodic work even after a full idle day; a new job wakes immediately", async () => {
  const { worker, hooks } = fixture();
  worker.wake();
  await settle();
  expect(hooks.check).toHaveBeenCalledTimes(1);
  expect(hooks.pause).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(86_400_000);
  expect(hooks.check).toHaveBeenCalledTimes(1);
  worker.wake();
  await settle();
  expect(hooks.start).toHaveBeenCalledTimes(2);
  expect(hooks.check).toHaveBeenCalledTimes(2);
  await worker.stop();
});

test("running work retains two-second pickup and is never paused mid-job", async () => {
  const { worker, hooks } = fixture();
  hooks.check.mockResolvedValueOnce({ busy: true });
  worker.wake();
  await settle();
  expect(hooks.pause).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1999);
  expect(hooks.check).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1);
  expect(hooks.check).toHaveBeenCalledTimes(2);
  expect(hooks.pause).toHaveBeenCalledTimes(1);
  await worker.stop();
});

test("a delayed durable retry uses one exact timer instead of idle polling", async () => {
  const { worker, hooks } = fixture();
  hooks.check.mockResolvedValueOnce({
    busy: false,
    nextAt: new Date(Date.now() + 900_000),
  });
  worker.wake();
  await settle();
  await jest.advanceTimersByTimeAsync(899_999);
  expect(hooks.check).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1);
  expect(hooks.check).toHaveBeenCalledTimes(2);
  await worker.stop();
});

test("a committed job racing suspension cannot be lost", async () => {
  const { worker, hooks } = fixture();
  hooks.pause.mockImplementationOnce(async () => worker.wake());
  worker.wake();
  await settle();
  expect(hooks.start).toHaveBeenCalledTimes(2);
  expect(hooks.check).toHaveBeenCalledTimes(2);
  await worker.stop();
});

test("failed queue checks retry and stopping cancels future work", async () => {
  const { worker, hooks } = fixture();
  hooks.check.mockRejectedValueOnce(new Error("temporary database failure"));
  worker.wake();
  await settle();
  expect(hooks.onError).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(2000);
  expect(hooks.check).toHaveBeenCalledTimes(2);
  await worker.stop();
  worker.wake();
  await jest.advanceTimersByTimeAsync(60_000);
  expect(hooks.check).toHaveBeenCalledTimes(2);
});
