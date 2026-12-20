/**
 * Fail-closed Prepared -> Activated gate for long-lived Node hosts.
 *
 * A newly born host may initialize local resources while it is prepared, but
 * it must not dispatch ordinary work until Rust commits the corresponding
 * routing transition and sends one generation-bound `activate` command.
 * Shutdown is the sole uncorrelated escape hatch so a prepared host can always
 * be terminated during rollback.
 *
 * The gate is deliberately transport-agnostic: callers feed parsed commands
 * to `handleCommand`, emit a handled response when present, and continue their
 * existing router only when `handled` is false. It never logs command content.
 */

const MAX_REQUEST_ID_BYTES = 256;
const CANONICAL_GENERATION = /^[1-9]\d*$/;
const ACTIVATE_KEYS = Object.freeze([
  'processGeneration',
  'requestId',
  'type',
]);
const SHUTDOWN_KEYS = Object.freeze(['type']);

const PASS_THROUGH = Object.freeze({ handled: false, response: null });
const SHUTDOWN_HANDLED = Object.freeze({ handled: true, response: null });

export class HostActivationGateError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'HostActivationGateError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new HostActivationGateError(code, message);
}

function hasExactKeys(value, expectedKeys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const actualKeys = Object.keys(value).sort();
  if (actualKeys.length !== expectedKeys.length) return false;
  return expectedKeys.every((key, index) => actualKeys[index] === key);
}

function resolveExpectedGeneration(raw) {
  if (typeof raw !== 'string' || !CANONICAL_GENERATION.test(raw)) {
    fail(
      'PROCESS_GENERATION_INVALID',
      'Host activation requires a canonical process generation',
    );
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || String(parsed) !== raw) {
    fail(
      'PROCESS_GENERATION_INVALID',
      'Host activation requires a canonical process generation',
    );
  }
  return parsed;
}

function validateActivateCommand(command, expectedGeneration) {
  if (!hasExactKeys(command, ACTIVATE_KEYS)) {
    fail(
      'ACTIVATION_COMMAND_MALFORMED',
      'Malformed host activation command',
    );
  }
  if (
    typeof command.requestId !== 'string' ||
    command.requestId.length === 0 ||
    Buffer.byteLength(command.requestId, 'utf8') > MAX_REQUEST_ID_BYTES
  ) {
    fail(
      'ACTIVATION_REQUEST_ID_INVALID',
      'Host activation request id is invalid',
    );
  }
  if (
    !Number.isSafeInteger(command.processGeneration) ||
    command.processGeneration <= 0
  ) {
    fail(
      'ACTIVATION_GENERATION_INVALID',
      'Host activation process generation is invalid',
    );
  }
  if (command.processGeneration !== expectedGeneration) {
    fail(
      'ACTIVATION_GENERATION_MISMATCH',
      'Host activation process generation does not match this host',
    );
  }
  return Object.freeze({
    requestId: command.requestId,
    processGeneration: command.processGeneration,
  });
}

function activationAck(identity, ok) {
  return Object.freeze({
    type: 'ack',
    command: 'activate',
    requestId: identity.requestId,
    ok,
    processGeneration: identity.processGeneration,
  });
}

function handled(response) {
  return Object.freeze({ handled: true, response });
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

/**
 * Create an activation gate for one process generation.
 *
 * @param {{
 *   processGeneration?: string,
 *   onActivate: () => void | Promise<void>,
 *   onShutdown: () => void | Promise<void>,
 * }} options
 * @returns {{
 *   handleCommand: (command: object) => Promise<{handled: boolean, response: object | null}>,
 *   phase: () => 'prepared' | 'activating' | 'activated' | 'failed' | 'shutdown',
 *   isActivated: () => boolean,
 *   processGeneration: () => number,
 * }}
 */
export function createHostActivationGate(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    fail(
      'ACTIVATION_GATE_OPTIONS_INVALID',
      'Host activation gate options are invalid',
    );
  }
  const expectedGeneration = resolveExpectedGeneration(
    options.processGeneration ?? process.env.ORION_PROCESS_GENERATION,
  );
  if (typeof options.onActivate !== 'function') {
    fail(
      'ACTIVATION_CALLBACK_INVALID',
      'Host activation callback is required',
    );
  }
  if (typeof options.onShutdown !== 'function') {
    fail('SHUTDOWN_CALLBACK_INVALID', 'Host shutdown callback is required');
  }

  let currentPhase = 'prepared';
  let activationIdentity = null;
  let activationPromise = null;
  let activationOutcome = 'none';
  let shutdownPromise = null;

  async function handleShutdown(command) {
    if (!hasExactKeys(command, SHUTDOWN_KEYS)) {
      currentPhase = 'failed';
      fail('SHUTDOWN_COMMAND_MALFORMED', 'Malformed host shutdown command');
    }
    if (shutdownPromise) return shutdownPromise;

    currentPhase = 'shutdown';
    const pendingShutdown = deferred();
    shutdownPromise = pendingShutdown.promise;
    let callbackResult;
    try {
      callbackResult = options.onShutdown();
    } catch {
      callbackResult = Promise.reject(new Error('shutdown callback failed'));
    }
    Promise.resolve(callbackResult).then(
      () => pendingShutdown.resolve(SHUTDOWN_HANDLED),
      () => {
        currentPhase = 'failed';
        pendingShutdown.reject(
          new HostActivationGateError(
            'SHUTDOWN_CALLBACK_FAILED',
            'Host shutdown callback failed',
          ),
        );
      },
    );
    return shutdownPromise;
  }

  async function handleActivation(command) {
    let identity;
    try {
      identity = validateActivateCommand(command, expectedGeneration);
    } catch (error) {
      currentPhase = 'failed';
      throw error;
    }

    if (activationIdentity) {
      if (
        identity.requestId === activationIdentity.requestId &&
        identity.processGeneration === activationIdentity.processGeneration
      ) {
        if (
          currentPhase === 'activating' ||
          currentPhase === 'activated' ||
          (currentPhase === 'failed' &&
            activationOutcome === 'callback-failed')
        ) {
          return activationPromise;
        }
        if (currentPhase === 'shutdown') {
          fail('HOST_ACTIVATION_GATE_CLOSED', 'Host activation gate is closed');
        }
        fail('HOST_ACTIVATION_GATE_FAILED', 'Host activation gate has failed');
      }
      currentPhase = 'failed';
      fail(
        'ACTIVATION_IDENTITY_CONFLICT',
        'Conflicting host activation identity',
      );
    }
    if (currentPhase !== 'prepared') {
      if (currentPhase !== 'shutdown') currentPhase = 'failed';
      fail('HOST_ACTIVATION_GATE_CLOSED', 'Host activation gate is closed');
    }

    activationIdentity = identity;
    currentPhase = 'activating';
    activationOutcome = 'pending';
    const pendingActivation = deferred();
    activationPromise = pendingActivation.promise;

    let callbackResult;
    try {
      callbackResult = options.onActivate();
    } catch {
      callbackResult = Promise.reject(new Error('activation callback failed'));
    }

    Promise.resolve(callbackResult).then(
      () => {
        if (currentPhase !== 'activating') {
          if (currentPhase !== 'shutdown') currentPhase = 'failed';
          activationOutcome = 'terminal';
          pendingActivation.resolve(handled(activationAck(identity, false)));
          return;
        }
        currentPhase = 'activated';
        activationOutcome = 'succeeded';
        pendingActivation.resolve(handled(activationAck(identity, true)));
      },
      () => {
        if (currentPhase !== 'shutdown') currentPhase = 'failed';
        activationOutcome = 'callback-failed';
        pendingActivation.resolve(handled(activationAck(identity, false)));
      },
    );
    return activationPromise;
  }

  async function handleCommand(command) {
    if (command?.type === 'shutdown') return handleShutdown(command);
    if (command?.type === 'activate') return handleActivation(command);

    if (currentPhase === 'activated') return PASS_THROUGH;
    if (currentPhase === 'failed') {
      fail('HOST_ACTIVATION_GATE_FAILED', 'Host activation gate has failed');
    }
    if (currentPhase === 'shutdown') {
      fail('HOST_ACTIVATION_GATE_CLOSED', 'Host activation gate is closed');
    }
    currentPhase = 'failed';
    fail(
      'COMMAND_BEFORE_ACTIVATION',
      'Host command is unavailable before activation',
    );
  }

  return Object.freeze({
    handleCommand,
    phase: () => currentPhase,
    isActivated: () => currentPhase === 'activated',
    processGeneration: () => expectedGeneration,
  });
}
