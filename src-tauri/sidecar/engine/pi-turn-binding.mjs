import { assertTrustedRunPolicyContext } from '../permissions/run-policy-context.mjs';

const bindingState = new WeakMap();

function validateTurn(turn) {
  if (!turn || typeof turn !== 'object' || Array.isArray(turn)) {
    throw new TypeError('Pi turn binding requires a turn object');
  }
  if (typeof turn.requestId !== 'string' || turn.requestId.length === 0) {
    throw new TypeError('Pi turn binding requires a requestId');
  }
  if (typeof turn.emit !== 'function') {
    throw new TypeError('Pi turn binding requires an emit callback');
  }
  if (typeof turn.canUseTool !== 'function') {
    throw new TypeError('Pi turn binding requires a canUseTool callback');
  }
  if (typeof turn.conversationId !== 'string' || turn.conversationId.length === 0) {
    throw new TypeError('Pi turn binding requires a conversationId');
  }
  if (turn.memoryInvoke != null && typeof turn.memoryInvoke !== 'function') {
    throw new TypeError('Pi turn binding memoryInvoke must be a function or null');
  }
  if (turn.cliConfigPath != null && typeof turn.cliConfigPath !== 'string') {
    throw new TypeError('Pi turn binding cliConfigPath must be a string or null');
  }
  if (turn.mediaCredsPath != null && typeof turn.mediaCredsPath !== 'string') {
    throw new TypeError('Pi turn binding mediaCredsPath must be a string or null');
  }
  const runPolicyContext = assertTrustedRunPolicyContext(turn.runPolicyContext);
  return Object.freeze({
    requestId: turn.requestId,
    conversationId: turn.conversationId,
    emit: turn.emit,
    canUseTool: turn.canUseTool,
    runPolicyContext,
    memoryInvoke: turn.memoryInvoke ?? null,
    subagentWriter: turn.subagentWriter ?? null,
    // Spec 5 (M16): the CURRENT turn's ORION_CLI_CONFIG temp-file path —
    // env-isolation middleware reads this through the binding delegate at
    // EXECUTION time so cached-session bash never exports a prior turn's
    // (already-unlinked) file.
    cliConfigPath: turn.cliConfigPath ?? null,
    mediaCredsPath: turn.mediaCredsPath ?? null,
  });
}

export function createPiTurnBinding(turn) {
  const initial = validateTurn(turn);
  let binding;
  binding = Object.freeze({
    emit: (...args) => bindingState.get(binding).turn.emit(...args),
    getRequestId: () => bindingState.get(binding).turn.requestId,
    getConversationId: () => bindingState.get(binding).turn.conversationId,
    canUseTool: (...args) => bindingState.get(binding).turn.canUseTool(...args),
    getRunPolicyContext: () => bindingState.get(binding).turn.runPolicyContext,
    getSubagentWriter: () => bindingState.get(binding).turn.subagentWriter,
    getMemoryInvoke: () => bindingState.get(binding).turn.memoryInvoke,
    getCliConfigPath: () => bindingState.get(binding).turn.cliConfigPath,
    getMediaCredsPath: () => bindingState.get(binding).turn.mediaCredsPath,
    invokeMemory: (...args) => {
      const memoryInvoke = bindingState.get(binding).turn.memoryInvoke;
      if (typeof memoryInvoke !== 'function') {
        throw new Error('Pi turn memory bridge is unavailable');
      }
      return memoryInvoke(...args);
    },
  });
  bindingState.set(binding, { turn: initial, activeToken: null });
  return binding;
}

export function isPiTurnBinding(binding) {
  return bindingState.has(binding);
}

export function assertPiTurnBinding(binding) {
  if (!bindingState.has(binding)) {
    throw new TypeError('Invalid Pi turn binding');
  }
  return binding;
}

export function refreshPiTurnBinding(binding, turn) {
  assertPiTurnBinding(binding);
  const state = bindingState.get(binding);
  if (state.activeToken) {
    throw new Error('Cannot refresh an active Pi turn');
  }
  const current = state.turn;
  const next = validateTurn(turn);
  if (next.runPolicyContext.policyIdentity !== current.runPolicyContext.policyIdentity) {
    throw new TypeError('Pi turn binding policy identity cannot change');
  }
  state.turn = next;
  return binding;
}

export function activatePiTurnBinding(binding) {
  assertPiTurnBinding(binding);
  const state = bindingState.get(binding);
  if (state.activeToken) {
    throw new Error('Cannot activate an active Pi turn');
  }
  const token = Symbol('pi-turn');
  state.activeToken = token;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (state.activeToken === token) state.activeToken = null;
  };
}
