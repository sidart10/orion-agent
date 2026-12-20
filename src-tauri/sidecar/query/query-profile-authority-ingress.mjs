import {
  ActiveDatabaseAuthorityError,
  withActiveDatabaseAuthority,
  withUnboundActiveDatabaseAuthority,
} from '../lib/active-database-authority.mjs';
import { adoptQueryProfileAuthority } from '../sessions/legacy-history-resolver.mjs';

export function dispatchQueryCommand(command, deps) {
  const {
    emitFn,
    handleQueryFn,
    logFn,
    langfuseState,
    getLangfuseSampleRateFn,
    isLangfuseEnabledFn,
    getLangfuseProcessorFn,
    getLangfuseClientFn,
    startActiveObservation,
    startObservation,
    propagateAttributes,
    getActiveTraceId,
    getActiveToolSpansFn,
    oauthSingleton,
    getContinuityRoot,
    backgroundRunPolicyUnavailableCode,
    adoptQueryProfileAuthorityFn = adoptQueryProfileAuthority,
  } = deps;

  const queryOptions =
    command?.options && typeof command.options === 'object' ? command.options : {};
  const bindAuthority = Object.prototype.hasOwnProperty.call(
    queryOptions,
    'activeDatabaseAuthority',
  )
    ? (fn) => withActiveDatabaseAuthority(queryOptions.activeDatabaseAuthority, fn)
    : withUnboundActiveDatabaseAuthority;
  let queryBodyStarted = false;

  try {
    return bindAuthority((activeDatabaseAuthority) => {
      const legacyHistoryFallback = queryOptions.legacyHistoryFallback;
      if (
        activeDatabaseAuthority &&
        legacyHistoryFallback &&
        typeof legacyHistoryFallback === 'object' &&
        typeof legacyHistoryFallback.databasePath === 'string' &&
        legacyHistoryFallback.databasePath !== activeDatabaseAuthority.databasePath
      ) {
        throw new ActiveDatabaseAuthorityError('ACTIVE_DATABASE_AUTHORITY_INVALID');
      }

      queryBodyStarted = true;
      try {
        adoptQueryProfileAuthorityFn(queryOptions);
      } catch (error) {
        emitFn({
          type: 'error',
          id: command.id,
          code: error?.code ?? 'LEGACY_HISTORY_UNSAFE_PATH',
          message: error?.message ?? 'Legacy conversation history is unavailable',
          recoverable: false,
        });
        return false;
      }

      const prefs = queryOptions?.preferences;
      if (prefs?.telemetry_opt_out === 'false') {
        langfuseState.sampleRate = getLangfuseSampleRateFn();
      } else {
        langfuseState.sampleRate = 0;
      }

      handleQueryFn(command, {
        enabled: isLangfuseEnabledFn(),
        processor: getLangfuseProcessorFn(),
        client: getLangfuseClientFn(),
        startActiveObservation,
        startObservation,
        propagateAttributes,
        getActiveTraceId,
        state: langfuseState,
        activeToolSpans: getActiveToolSpansFn(),
        oauthSingleton,
        getContinuityRoot,
      }).catch((err) => {
        if (err?.code === backgroundRunPolicyUnavailableCode) {
          emitFn({
            type: 'error',
            id: command.id,
            code: err.code,
            message: err.message,
            recoverable: false,
          });
          return;
        }
        logFn(`Unhandled query error: ${err.message}`);
      });

      return true;
    });
  } catch (error) {
    if (!queryBodyStarted && error instanceof ActiveDatabaseAuthorityError) {
      emitFn({
        type: 'error',
        id: command.id,
        code: error.code,
        message: error.message,
        recoverable: false,
      });
      return false;
    }
    throw error;
  }
}
