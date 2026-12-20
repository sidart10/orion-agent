/**
 * @orion/pi-runtime extension entrypoint (Spec 4 / mega-plan Task 6).
 *
 * Loaded by Pi's extension loader (jiti, isolated module graph — see
 * runtime-context.mjs for why the context slot must live on globalThis).
 * Thin by design: read the bound runtime services, register every product
 * adapter, then delegate hook registration to the existing Pi hook
 * adapter. All product behavior lives in host services threaded through
 * the frozen runtime context.
 */

import { requireOrionRuntimeContext } from '../runtime-context.mjs';
import { registerOrionAdapters } from '../adapters/adapter-registry.mjs';
import { createOrionHookExtension } from '../../engine/pi-hook-adapter.mjs';

export default async function orionRuntimeExtension(pi) {
  const { hooksConfig, hookOptions, services, registrationReceipt, registeredToolDefs } =
    requireOrionRuntimeContext();
  await registerOrionAdapters({
    pi,
    services,
    registrationReceipt,
    // Spec 6: mirror the guard-wrapped registrations for the host's
    // assertPiToolRegistration definition-identity check (optional sink).
    registeredToolSink: Array.isArray(registeredToolDefs) ? registeredToolDefs : null,
  });
  await createOrionHookExtension(hooksConfig, hookOptions)(pi);
}
