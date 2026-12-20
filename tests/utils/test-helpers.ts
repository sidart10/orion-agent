/**
 * Common Test Utilities
 *
 * Shared helper functions for unit and integration tests.
 */

/**
 * Wait for a condition to become true with timeout
 *
 * Useful for testing async operations that complete at an unknown time,
 * such as:
 * - Waiting for MSW mock to receive requests
 * - Waiting for state changes in event-driven systems
 * - Polling for side effects
 *
 * @param condition - Function that returns true when condition is met
 * @param timeoutMs - Maximum time to wait before throwing
 * @param checkIntervalMs - How often to check the condition
 * @throws Error if condition not met within timeout
 *
 * @example
 * ```typescript
 * const traces: LangfuseTrace[] = [];
 *
 * // ... trigger operation that emits traces
 *
 * await waitForCondition(() => traces.length >= 1, 5000);
 * expect(traces[0].name).toBe('chat-query');
 * ```
 */
export async function waitForCondition(
  condition: () => boolean,
  timeoutMs: number,
  checkIntervalMs = 100
): Promise<void> {
  const startTime = Date.now();

  while (Date.now() - startTime < timeoutMs) {
    if (condition()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, checkIntervalMs));
  }

  throw new Error(`Condition not met within ${timeoutMs}ms timeout`);
}

/**
 * Wait for an async condition to become true with timeout
 *
 * Same as waitForCondition but supports async condition functions.
 *
 * @param condition - Async function that returns true when condition is met
 * @param timeoutMs - Maximum time to wait before throwing
 * @param checkIntervalMs - How often to check the condition
 * @throws Error if condition not met within timeout
 *
 * @example
 * ```typescript
 * await waitForAsyncCondition(async () => {
 *   const count = await db.getTraceCount();
 *   return count >= 1;
 * }, 5000);
 * ```
 */
export async function waitForAsyncCondition(
  condition: () => Promise<boolean>,
  timeoutMs: number,
  checkIntervalMs = 100
): Promise<void> {
  const startTime = Date.now();

  while (Date.now() - startTime < timeoutMs) {
    if (await condition()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, checkIntervalMs));
  }

  throw new Error(`Async condition not met within ${timeoutMs}ms timeout`);
}

/**
 * Promise-based delay utility
 *
 * @param ms - Milliseconds to wait
 *
 * @example
 * ```typescript
 * await delay(100);
 * ```
 */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Retry an operation with exponential backoff
 *
 * Useful for flaky operations that may succeed on retry.
 *
 * @param operation - Function to retry
 * @param maxAttempts - Maximum number of attempts
 * @param baseDelayMs - Initial delay between attempts
 * @returns Result of successful operation
 * @throws Last error if all attempts fail
 *
 * @example
 * ```typescript
 * const result = await retryWithBackoff(
 *   () => fetchFromFlakyService(),
 *   3,
 *   100
 * );
 * ```
 */
export async function retryWithBackoff<T>(
  operation: () => Promise<T>,
  maxAttempts: number,
  baseDelayMs: number
): Promise<T> {
  let lastError: Error | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));

      if (attempt < maxAttempts) {
        const delayMs = baseDelayMs * Math.pow(2, attempt - 1);
        await delay(delayMs);
      }
    }
  }

  throw lastError ?? new Error('All retry attempts failed');
}

/**
 * Assert that an operation completes within a time limit
 *
 * @param fn - Async function to execute
 * @param maxMs - Maximum allowed execution time in milliseconds
 * @param message - Optional custom error message
 *
 * @example
 * ```typescript
 * await assertCompletesWithin(
 *   () => initLangfuse(),
 *   100,
 *   'Langfuse initialization too slow'
 * );
 * ```
 */
export async function assertCompletesWithin(
  fn: () => void | Promise<void>,
  maxMs: number,
  message?: string
): Promise<void> {
  const start = performance.now();
  await fn();
  const elapsed = performance.now() - start;

  if (elapsed > maxMs) {
    throw new Error(
      message ?? `Expected to complete within ${maxMs}ms but took ${elapsed.toFixed(2)}ms`
    );
  }
}

/**
 * Create a deferred promise for testing async flows
 *
 * Returns a promise along with its resolve/reject functions,
 * allowing external control over when the promise settles.
 *
 * @returns Object with promise and resolve/reject functions
 *
 * @example
 * ```typescript
 * const { promise, resolve } = createDeferredPromise<string>();
 *
 * // Later...
 * resolve('done');
 *
 * const result = await promise;
 * expect(result).toBe('done');
 * ```
 */
export function createDeferredPromise<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;

  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

/**
 * Collect items pushed to an array over time
 *
 * Useful for capturing events emitted during a test.
 *
 * @returns Object with items array and push function
 *
 * @example
 * ```typescript
 * const { items, push } = createCollector<string>();
 *
 * eventEmitter.on('message', push);
 *
 * // ... trigger events
 *
 * expect(items).toContain('expected message');
 * ```
 */
export function createCollector<T>(): {
  items: T[];
  push: (item: T) => void;
  clear: () => void;
} {
  const items: T[] = [];

  return {
    items,
    push: (item: T) => items.push(item),
    clear: () => { items.length = 0; },
  };
}
