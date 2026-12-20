/**
 * billing-models adapter — subscribes to Pi usage/model-switch events and
 * calls the matching host service.
 *
 * `services.usage.report(event)` is bound by engine/pi-host-services.mjs to
 * an inert diagnostic recorder; the per-turn billing report is
 * `reportPiUsage` (usage-reporter.mjs), called from
 * engine/pi-query-lifecycle.mjs. `reportPiUsage` holds the billing skip
 * guards (subscription-auth, `orion-anthropic`, BYOK, Worker-proxied). The
 * adapter never clones those guards and never POSTs itself — a second
 * report would double-bill.
 *
 * `services.models.requestSwitch(route)` logs and does not switch the model
 * (it ignores `set` / `initial` sources so the `switch_model` tool and this
 * adapter cannot loop).
 */

export const billingModelsAdapter = {
  id: 'billing-models',
  requiredServices: ['usage.report', 'models.requestSwitch'],
  async register({ pi, services }) {
    // Usage: turn_end carries the assistant message (usage lives on it).
    pi.on('turn_end', (event) => {
      const usage = event?.message?.usage;
      if (!usage) return undefined;
      return services.usage.report({
        model: event.message.model,
        provider: event.message.provider,
        usage,
      });
    });
    // Model switch: model_select fires with the newly selected model.
    pi.on('model_select', (event) =>
      services.models.requestSwitch({
        model: event?.model,
        previousModel: event?.previousModel,
        source: event?.source,
      }),
    );
  },
};
