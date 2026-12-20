const liveTurnMediaCredsGetters = new Map();

export function registerTurnMediaCredsGetter(conversationId, getMediaCredsPath) {
  if (!conversationId || typeof getMediaCredsPath !== "function") return null;
  const lease = Symbol(`turn-media-creds:${conversationId}`);
  liveTurnMediaCredsGetters.set(conversationId, {
    lease,
    getMediaCredsPath,
  });
  return lease;
}

export function unregisterTurnMediaCredsGetter(conversationId, lease) {
  if (!conversationId || !lease) return false;
  const activeLease = liveTurnMediaCredsGetters.get(conversationId);
  if (!activeLease || activeLease.lease !== lease) return false;
  liveTurnMediaCredsGetters.delete(conversationId);
  return true;
}

export function resolveTurnMediaCredsPath(conversationId) {
  const activeLease = liveTurnMediaCredsGetters.get(conversationId);
  if (typeof activeLease?.getMediaCredsPath !== "function") return null;
  return activeLease.getMediaCredsPath() ?? null;
}

export function _resetTurnMediaCredsGettersForTests() {
  liveTurnMediaCredsGetters.clear();
}
