/**
 * TtsEngine worker protocol tests (M06.11): stale run-token responses are
 * dropped, current ones resolve, progress is routed, and a poisoned engine
 * state restarts a fresh worker with a forced-WASM repost.
 */
import { describe, expect, it, vi } from 'vitest';
import * as offline from '../../src/lib/offline';
import { TtsEngine, type TtsWorkerLike } from '../../src/lib/tts/tts';
import type { SynthResult, TtsWorkerResponse } from '../../src/lib/tts/protocol';

class FakeWorker implements TtsWorkerLike {
  posted: Record<string, unknown>[] = [];
  terminated = false;
  private readonly listeners = new Map<string, ((event: Event) => void)[]>();

  addEventListener<K extends 'message' | 'error' | 'messageerror'>(
    type: K,
    listener: (event: WorkerEventMap[K]) => void
  ): void {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener as (event: Event) => void);
    this.listeners.set(type, listeners);
  }

  crash(type: 'error' | 'messageerror' = 'error'): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ message: 'worker failed', preventDefault() {} } as unknown as Event);
    }
  }

  postMessage(message: unknown): void {
    this.posted.push(message as Record<string, unknown>);
  }

  terminate(): void {
    this.terminated = true;
  }

  emit(data: TtsWorkerResponse): void {
    for (const listener of this.listeners.get('message') ?? []) {
      listener({ data } as MessageEvent<TtsWorkerResponse>);
    }
  }
}

function makeEngine(): { engine: TtsEngine; workers: FakeWorker[] } {
  const workers: FakeWorker[] = [];
  const engine = new TtsEngine(() => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker;
  });
  return { engine, workers };
}

const baseInput = {
  projectId: 'p1',
  runToken: 'run-a',
  text: 'hello',
  voice: 'af_heart',
  preferDevice: 'wasm' as const
};

function synthResult(): SynthResult {
  const pcm = new Float32Array([0.1, -0.2, 0.05]);
  return {
    pcm,
    sampleRate: 24000,
    backend: 'wasm',
    voice: 'af_heart',
    engineLoadMs: 12,
    synthesisMs: 34,
    maxAbsSample: 0.2
  };
}

it('forwards speed to the worker, including a non-default value', async () => {
  const { engine, workers } = makeEngine();
  const pending = engine.synthesize({ ...baseInput, speed: 1.75 });
  expect(workers[0].posted[0]).toMatchObject({ speed: 1.75 });
  engine.dispose();
  await pending;
});

it('starts a new worker for the other engine, and only then', async () => {
  const { engine, workers } = makeEngine();
  const speak = async (voice: string, worker: number): Promise<void> => {
    const pending = engine.synthesize({ ...baseInput, voice });
    const request = workers[worker].posted.at(-1)!;
    expect(request.voice).toBe(voice);
    workers[worker].emit({
      type: 'synth-result',
      requestId: request.requestId as string,
      projectId: 'p1',
      runToken: 'run-a',
      result: synthResult()
    });
    expect((await pending).kind).toBe('result');
  };
  await speak('af_heart', 0);
  await speak('bm_daniel', 0);
  await speak('st_f1', 1);
  expect(workers[0].terminated).toBe(true);
  await speak('st_m3', 1);
  expect(workers).toHaveLength(2);
  expect(workers[1].terminated).toBe(false);
  engine.dispose();
});

describe('shared GPU passes', () => {
  const input = { ...baseInput, voice: 'st_f1', preferDevice: 'webgpu' as const };
  const reply = (worker: FakeWorker, requestId: string): void =>
    worker.emit({
      type: 'synth-result',
      requestId,
      projectId: 'p1',
      runToken: 'run-a',
      result: { ...synthResult(), backend: 'webgpu' }
    });
  const idsOf = (message: Record<string, unknown>): string[] => [
    message.requestId as string,
    ...((message.more as { requestId: string }[] | undefined) ?? []).map((m) => m.requestId)
  ];

  it('speaks the first passage alone, then groups waiting passages of the same run', async () => {
    const { engine, workers } = makeEngine();
    const results = ['a', 'b', 'c', 'd', 'e', 'f'].map((text) =>
      engine.synthesize({ ...input, text })
    );
    const other = engine.synthesize({ ...input, text: 'preview', runToken: 'preview' });
    const [worker] = workers;
    expect(worker.posted[0]).toMatchObject({ text: 'a' });
    expect(worker.posted[0].more).toBeUndefined();
    reply(worker, idsOf(worker.posted[0])[0]);
    expect(worker.posted[1]).toMatchObject({
      text: 'b',
      more: [{ text: 'c' }, { text: 'd' }, { text: 'e' }]
    });
    for (const id of idsOf(worker.posted[1])) reply(worker, id);
    expect(worker.posted[2]).toMatchObject({ text: 'f' });
    expect(worker.posted[2].more).toBeUndefined(); // never mixed with another run
    reply(worker, idsOf(worker.posted[2])[0]);
    expect((await Promise.all(results)).every((outcome) => outcome.kind === 'result')).toBe(true);
    engine.dispose();
    await other;
  });

  it('retries every passage of a failed pass on the CPU, one at a time', async () => {
    const { engine, workers } = makeEngine();
    const results = ['a', 'b', 'c'].map((text) => engine.synthesize({ ...input, text }));
    reply(workers[0], idsOf(workers[0].posted[0])[0]);
    workers[0].emit({
      type: 'synth-error',
      requestId: workers[0].posted[1].requestId as string,
      projectId: 'p1',
      runToken: 'run-a',
      errorType: 'engine-state-corrupted',
      error: 'device lost'
    });
    expect(workers[0].terminated).toBe(true);
    for (const [index, text] of ['b', 'c'].entries()) {
      const message = workers[1].posted[index];
      expect(message).toMatchObject({ text, preferDevice: 'wasm' });
      expect(message.more).toBeUndefined();
      reply(workers[1], message.requestId as string);
    }
    expect((await Promise.all(results)).every((outcome) => outcome.kind === 'result')).toBe(true);
    engine.dispose();
  });

  it('never groups Kokoro, and pausing cancels the whole pass', async () => {
    const { engine, workers } = makeEngine();
    const kokoro = ['a', 'b', 'c'].map((text) =>
      engine.synthesize({ ...input, text, voice: 'af_heart' })
    );
    for (let i = 0; i < 3; i += 1) {
      expect(workers[0].posted[i].more).toBeUndefined();
      reply(workers[0], workers[0].posted[i].requestId as string);
    }
    await Promise.all(kokoro);
    const paused = ['a', 'b', 'c'].map((text) => engine.synthesize({ ...input, text }));
    reply(workers[1], workers[1].posted[0].requestId as string);
    expect(idsOf(workers[1].posted[1])).toHaveLength(2);
    expect(engine.cancelRun('run-a')).toHaveLength(2);
    expect(workers[1].terminated).toBe(true);
    expect((await Promise.all(paused)).map((outcome) => outcome.kind)).toEqual([
      'result',
      'error',
      'error'
    ]);
  });
});

describe('TtsEngine worker protocol', () => {
  it('strict GPU requests report a GPU failure without a CPU retry', async () => {
    const { engine, workers } = makeEngine();
    const promise = engine.synthesize({
      ...baseInput,
      preferDevice: 'webgpu',
      requireWebGpu: true
    });
    const posted = workers[0].posted[0];
    expect(posted.requireWebGpu).toBe(true);
    workers[0].emit({
      type: 'synth-error',
      requestId: String(posted.requestId),
      projectId: 'p1',
      runToken: 'run-a',
      errorType: 'engine-state-corrupted',
      error: 'GPU unavailable'
    });
    expect(await promise).toMatchObject({ kind: 'error', error: 'GPU unavailable' });
    expect(workers).toHaveLength(1);
    expect(workers[0].terminated).toBe(true);
  });
  it('resolves a result whose run token matches', async () => {
    const { engine, workers } = makeEngine();
    const promise = engine.synthesize(baseInput);
    expect(workers).toHaveLength(1);
    const posted = workers[0].posted[0];
    expect(posted.type).toBe('synthesize');
    const requestId = String(posted.requestId);
    expect(posted.runToken).toBe('run-a');

    workers[0].emit({
      type: 'synth-result',
      requestId,
      projectId: 'p1',
      runToken: 'run-a',
      result: synthResult()
    });
    const outcome = await promise;
    expect(outcome.kind).toBe('result');
    if (outcome.kind === 'result') {
      expect(outcome.result.sampleRate).toBe(24000);
    }
  });

  it('drops a response with a stale run token (M06.4 late responses)', async () => {
    const { engine, workers } = makeEngine();
    const promise = engine.synthesize(baseInput);
    const requestId = String(workers[0].posted[0].requestId);

    // A newer run rotated the token; this response belongs to nobody.
    workers[0].emit({
      type: 'synth-result',
      requestId,
      projectId: 'p1',
      runToken: 'run-B-later',
      result: synthResult()
    });
    const outcome = await promise;
    expect(outcome).toEqual({
      kind: 'error',
      errorType: 'AbortError',
      error: 'superseded by a newer run'
    });

    // Pending entry is cleared: emitting again must be a no-op, not a throw
    // and not a second resolution.
    expect(() => {
      workers[0].emit({
        type: 'synth-error',
        requestId,
        projectId: 'p1',
        runToken: 'run-B-later',
        errorType: 'RuntimeError',
        error: 'late failure'
      });
    }).not.toThrow();
  });

  it('routes progress for the matching token', async () => {
    const { engine, workers } = makeEngine();
    const seen: string[] = [];
    const promise = engine.synthesize({ ...baseInput, onProgress: (p) => seen.push(p.stage) });
    const requestId = String(workers[0].posted[0].requestId);

    workers[0].emit({
      type: 'synth-progress',
      requestId,
      projectId: 'p1',
      runToken: 'run-a',
      progress: { stage: 'model-loading', loaded: 1, total: 2 }
    });
    workers[0].emit({
      type: 'synth-result',
      requestId,
      projectId: 'p1',
      runToken: 'run-a',
      result: synthResult()
    });
    await promise;
    expect(seen).toEqual(['model-loading']);
  });

  it('restarts a fresh worker on engine-state-corrupted and reposts as wasm', async () => {
    const { engine, workers } = makeEngine();
    const promise = engine.synthesize({ ...baseInput, preferDevice: 'webgpu' });
    const requestId = String(workers[0].posted[0].requestId);

    workers[0].emit({
      type: 'synth-error',
      requestId,
      projectId: 'p1',
      runToken: 'run-a',
      errorType: 'engine-state-corrupted',
      error: '[webgpu] Failed to get GPU adapter'
    });
    expect(workers[0].terminated).toBe(true);
    expect(workers).toHaveLength(2);
    const repost = workers[1].posted[0];
    expect(repost.requestId).toBe(requestId);
    expect(repost.preferDevice).toBe('wasm');

    workers[1].emit({
      type: 'synth-result',
      requestId,
      projectId: 'p1',
      runToken: 'run-a',
      result: synthResult()
    });
    const outcome = await promise;
    expect(outcome.kind).toBe('result');
    if (outcome.kind === 'result') {
      expect(outcome.result.backendNote).toContain('WebGPU failed');
      expect(outcome.result.backendNote).toContain('Failed to get GPU adapter');
    }
    const next = engine.synthesize({ ...baseInput, preferDevice: 'webgpu' });
    const nextRequest = workers[1].posted[1];
    expect(nextRequest.preferDevice).toBe('wasm');
    workers[1].emit({
      type: 'synth-result',
      requestId: String(nextRequest.requestId),
      projectId: 'p1',
      runToken: 'run-a',
      result: synthResult()
    });
    expect(await next).toMatchObject({
      kind: 'result',
      result: { backend: 'wasm', backendNote: expect.stringContaining('WebGPU failed') }
    });
  });

  it('dispose resolves every pending request as AbortError', async () => {
    const { engine } = makeEngine();
    const promise = engine.synthesize(baseInput);
    engine.dispose();
    const outcome = await promise;
    expect(outcome).toEqual({ kind: 'error', errorType: 'AbortError', error: 'engine disposed' });
  });

  it('reports a failed fallback without repeatedly restarting workers', async () => {
    const { engine, workers } = makeEngine();
    const promise = engine.synthesize({ ...baseInput, preferDevice: 'webgpu' });
    const requestId = String(workers[0].posted[0].requestId);
    const failure: TtsWorkerResponse = {
      type: 'synth-error',
      requestId,
      projectId: 'p1',
      runToken: 'run-a',
      errorType: 'engine-state-corrupted',
      error: 'model initialization failed'
    };
    workers[0].emit(failure);
    workers[1].emit(failure);
    expect(await promise).toMatchObject({ kind: 'error', error: 'model initialization failed' });
    expect(workers).toHaveLength(2);

    // Disposal gives a new run a chance to use repaired GPU assets.
    engine.dispose();
    const next = engine.synthesize({ ...baseInput, preferDevice: 'webgpu' });
    expect(workers[2].posted[0].preferDevice).toBe('webgpu');
    engine.dispose();
    expect(await next).toMatchObject({ kind: 'error', errorType: 'AbortError' });
  });

  it('cancelPending terminates inference and resolves without a worker reply (M09.5)', async () => {
    const { engine, workers } = makeEngine();
    const promise = engine.synthesize(baseInput);
    const requestId = String(workers[0].posted[0].requestId);

    const cancelled = engine.cancelPending();
    expect(cancelled).toEqual([requestId]);
    expect(workers[0].terminated).toBe(true);
    expect(await promise).toMatchObject({ kind: 'error', errorType: 'AbortError' });

    // A late reply from the terminated worker cannot change the outcome.
    workers[0].emit({
      type: 'synth-error',
      requestId,
      projectId: 'p1',
      runToken: 'run-a',
      errorType: 'AbortError',
      error: 'synthesis cancelled'
    });
    const outcome = await promise;
    expect(outcome).toEqual({
      kind: 'error',
      errorType: 'AbortError',
      error: 'synthesis cancelled'
    });
    // The cancel may have poisoned in-worker loader promises mid-init, so the
    // engine retires this worker; the next synthesis gets a fresh one (G17).
    expect(workers[0].terminated).toBe(true);
    const retry = engine.synthesize(baseInput);
    expect(workers).toHaveLength(2);
    workers[1].emit({
      type: 'synth-result',
      requestId: String(workers[1].posted[0].requestId),
      projectId: 'p1',
      runToken: 'run-a',
      result: synthResult()
    });
    expect((await retry).kind).toBe('result');
  });
});

function complete(worker: FakeWorker, index = 0): void {
  const request = worker.posted[index];
  worker.emit({
    type: 'synth-result',
    requestId: String(request.requestId),
    projectId: 'p1',
    runToken: 'run-a',
    result: synthResult()
  });
}

describe('TtsEngine request lifecycle', () => {
  it('serializes requests and preserves queued work across GPU recovery', async () => {
    const { engine, workers } = makeEngine();
    const first = engine.synthesize({ ...baseInput, preferDevice: 'webgpu' });
    const second = engine.synthesize({ ...baseInput, preferDevice: 'webgpu', text: 'second' });
    expect(workers[0].posted).toHaveLength(1);
    const requestId = String(workers[0].posted[0].requestId);
    workers[0].emit({
      type: 'synth-error',
      requestId,
      projectId: 'p1',
      runToken: 'run-a',
      errorType: 'engine-state-corrupted',
      error: 'GPU unavailable'
    });
    expect(workers[1].posted).toHaveLength(1);
    // The same id is retried, so checking the id alone cannot reject this stale event.
    complete(workers[0]);
    expect(workers[1].posted).toHaveLength(1);
    complete(workers[1]);
    expect((await first).kind).toBe('result');
    expect(workers[1].posted).toHaveLength(2);
    expect(workers[1].posted[1]).toMatchObject({ text: 'second', preferDevice: 'wasm' });
    complete(workers[1], 1);
    expect(await second).toMatchObject({
      kind: 'result',
      result: { backendNote: expect.stringContaining('GPU unavailable') }
    });
  });

  it.each(['error', 'messageerror'] as const)(
    'settles %s and runs queued work in a fresh worker',
    async (type) => {
      const { engine, workers } = makeEngine();
      const first = engine.synthesize(baseInput);
      const second = engine.synthesize({ ...baseInput, text: 'queued' });
      workers[0].crash(type);
      expect(await first).toMatchObject({ kind: 'error', errorType: 'WorkerError' });
      expect(workers[0].terminated).toBe(true);
      expect(workers[1].posted[0]).toMatchObject({ text: 'queued' });
      workers[0].crash(type);
      expect(workers).toHaveLength(2);
      complete(workers[1]);
      expect((await second).kind).toBe('result');
    }
  );

  it('cancels active and queued requests immediately, then permits new work', async () => {
    const { engine, workers } = makeEngine();
    const promises = [engine.synthesize(baseInput), engine.synthesize(baseInput)];
    expect(workers[0].posted).toHaveLength(1);
    expect(engine.cancelPending()).toHaveLength(2);
    expect(await Promise.all(promises)).toEqual([
      { kind: 'error', errorType: 'AbortError', error: 'synthesis cancelled' },
      { kind: 'error', errorType: 'AbortError', error: 'synthesis cancelled' }
    ]);
    const retry = engine.synthesize(baseInput);
    complete(workers[0]);
    expect(workers[1].posted).toHaveLength(1);
    complete(workers[1]);
    expect((await retry).kind).toBe('result');
  });

  it('settles worker construction and postMessage exceptions', async () => {
    const unavailable = new TtsEngine(() => {
      throw new Error('worker unavailable');
    });
    expect(await unavailable.synthesize(baseInput)).toMatchObject({
      kind: 'error',
      errorType: 'WorkerError',
      error: 'worker unavailable'
    });
    const worker = new FakeWorker();
    worker.postMessage = () => {
      throw new Error('cannot post');
    };
    const engine = new TtsEngine(() => worker);
    expect(await engine.synthesize(baseInput)).toMatchObject({
      kind: 'error',
      error: 'cannot post'
    });
    expect(worker.terminated).toBe(true);
  });
});

it('invalidates successful setup after cache removal before dispatching queued work', async () => {
  const epoch = vi.spyOn(offline, 'getAssetEpoch').mockReturnValue(0);
  const { engine, workers } = makeEngine();
  try {
    const first = engine.synthesize(baseInput);
    const second = engine.synthesize(baseInput);
    epoch.mockReturnValue(1);
    expect(workers[0].terminated).toBe(false);
    complete(workers[0]);
    expect((await first).kind).toBe('result');
    expect(workers[0].terminated).toBe(true);
    expect(workers).toHaveLength(2);
    complete(workers[1]);
    expect((await second).kind).toBe('result');
  } finally {
    engine.dispose();
    epoch.mockRestore();
  }
});

it('canceling a queued preview preserves active generation and its warm worker', async () => {
  const { engine, workers } = makeEngine();
  const generation = engine.synthesize(baseInput);
  const preview = engine.synthesize({ ...baseInput, runToken: 'preview' });
  expect(engine.cancelRun('preview')).toHaveLength(1);
  await expect(preview).resolves.toMatchObject({ kind: 'error', errorType: 'AbortError' });
  expect(workers[0].terminated).toBe(false);
  const request = workers[0].posted[0];
  workers[0].emit({
    type: 'synth-result',
    requestId: String(request.requestId),
    projectId: 'p1',
    runToken: 'run-a',
    result: synthResult()
  });
  await expect(generation).resolves.toMatchObject({ kind: 'result' });
  expect(engine.cancelRun('run-a')).toEqual([]);
  expect(workers[0].terminated).toBe(false);
  engine.dispose();
});

it('canceling an active preview restarts only its worker and preserves queued generation', async () => {
  const { engine, workers } = makeEngine();
  const preview = engine.synthesize({ ...baseInput, runToken: 'preview' });
  const generation = engine.synthesize(baseInput);
  engine.cancelRun('preview');
  await expect(preview).resolves.toMatchObject({ kind: 'error', errorType: 'AbortError' });
  expect(workers[0].terminated).toBe(true);
  expect(workers).toHaveLength(2);
  const request = workers[1].posted[0];
  workers[1].emit({
    type: 'synth-result',
    requestId: String(request.requestId),
    projectId: 'p1',
    runToken: 'run-a',
    result: synthResult()
  });
  await expect(generation).resolves.toMatchObject({ kind: 'result' });
  engine.dispose();
});

describe('warm-up and gentle stopping', () => {
  const gpu = { ...baseInput, preferDevice: 'webgpu' as const };
  const reply = (
    worker: FakeWorker,
    index: number,
    backend: 'webgpu' | 'wasm' = 'webgpu'
  ): void => {
    const { requestId, projectId, runToken } = worker.posted[index] as Record<string, string>;
    const result = { ...synthResult(), backend };
    worker.emit({ type: 'synth-result', requestId, projectId, runToken, result });
  };

  it('loads a model once, ahead of the first real request', async () => {
    const { engine, workers } = makeEngine();
    engine.warmUp(gpu);
    engine.warmUp({ ...gpu, voice: 'af_bella' });
    expect(workers).toHaveLength(1);
    expect(workers[0].posted).toEqual([expect.objectContaining({ text: 'Ready.' })]);
    // The real passage waits its turn and hears how the loading goes.
    const onProgress = vi.fn();
    const onLoading = vi.fn();
    engine.onLoading = onLoading;
    const spoken = engine.synthesize({ ...gpu, onProgress });
    const { requestId, projectId, runToken } = workers[0].posted[0] as Record<string, string>;
    const progress = { stage: 'model-loading' as const, loaded: 1, total: 2 };
    workers[0].emit({ type: 'synth-progress', requestId, projectId, runToken, progress });
    expect(onProgress).toHaveBeenCalledWith(progress);
    expect(onLoading).toHaveBeenLastCalledWith(progress);
    reply(workers[0], 0);
    reply(workers[0], 1);
    expect((await spoken).kind).toBe('result');
    engine.warmUp(gpu);
    expect(workers[0].posted).toHaveLength(2);
  });

  it('changes engine while the other one is still loading, but never interrupts real work', () => {
    const { engine, workers } = makeEngine();
    engine.warmUp(gpu);
    engine.warmUp({ ...gpu, voice: 'st_f1' });
    expect(workers.map((worker) => worker.terminated)).toEqual([true, false]);
    expect(workers[1].posted[0]).toMatchObject({ voice: 'st_f1' });
    void engine.synthesize({ ...gpu, voice: 'st_f1' });
    engine.warmUp(gpu);
    expect(workers).toHaveLength(2);
  });

  it('a stopped run ends at once while its last passage finishes unheard', async () => {
    const { engine, workers } = makeEngine();
    engine.warmUp(gpu);
    reply(workers[0], 0);
    const stopped = engine.synthesize(gpu);
    engine.cancelRun('run-a', { keepModel: true });
    expect(await stopped).toMatchObject({ kind: 'error', errorType: 'AbortError' });
    const next = engine.synthesize({ ...gpu, runToken: 'run-b', text: 'next' });
    expect(workers[0].posted).toHaveLength(2);
    reply(workers[0], 1);
    expect(workers[0].posted[2]).toMatchObject({ text: 'next' });
    reply(workers[0], 2);
    expect((await next).kind).toBe('result');
    expect(workers).toHaveLength(1);
  });

  it('a stopped passage that takes too long, or fails, still frees the queue', async () => {
    vi.useFakeTimers();
    try {
      for (const end of ['timeout', 'error'] as const) {
        const { engine, workers } = makeEngine();
        engine.warmUp(gpu);
        reply(workers[0], 0);
        void engine.synthesize(gpu);
        engine.cancelRun('run-a', { keepModel: true });
        const next = engine.synthesize({ ...gpu, runToken: 'run-b', text: 'next' });
        if (end === 'timeout') vi.advanceTimersByTime(2_500);
        else {
          const { requestId, projectId, runToken } = workers[0].posted[1] as Record<string, string>;
          const failure = { errorType: 'engine-state-corrupted', error: 'device lost' };
          workers[0].emit({ type: 'synth-error', requestId, projectId, runToken, ...failure });
        }
        expect(workers.map((worker) => worker.terminated)).toEqual([true, false]);
        reply(workers[1], 0);
        expect((await next).kind).toBe('result');
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
