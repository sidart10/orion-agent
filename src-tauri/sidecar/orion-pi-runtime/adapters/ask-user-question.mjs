/**
 * ask-user-question adapter — registers `ask_user_question`;
 * suspend/resume flows through `services.questions.request(params, signal)`.
 *
 * Spec 6 (M6 — byte-parity with the live pi-tools contract): the registered
 * tool follows `services.questions.describeTool()` when the host provides
 * it (the REAL pi-tools definition's Typebox-authored parameters and
 * description), and `execute` passes well-formed params through UNCHANGED,
 * returning the service's full tool-result envelope unchanged. Host-side
 * the service delegates to the real pi-tools ask_user_question definition —
 * questionRequest emit shape, `Q:…\nA:…` answer formatting, the
 * noUserAvailable auto-deny, and the option.preview drop+log (D1) are all
 * pi-tools' own code.
 *
 * The <2-options malformed-reject stays ADAPTER-side (byte-identical text
 * to pi-tools') so a malformed model call never suspends at all.
 */

export const askUserQuestionAdapter = {
  id: 'ask-user-question',
  requiredServices: ['questions.request'],
  async register({ pi, services }) {
    const described =
      typeof services.questions.describeTool === 'function'
        ? services.questions.describeTool()
        : null;
    const fallback = {
      name: 'ask_user_question',
      label: 'Ask User Question',
      description:
        'Ask the user a clarifying question with at least two concrete options. Use sparingly — only when a decision genuinely needs user input.',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'The question to ask.' },
          header: {
            type: 'string',
            description: 'Optional short header shown above the question.',
          },
          options: {
            type: 'array',
            description: 'At least two concrete options.',
            items: {
              type: 'object',
              properties: {
                label: { type: 'string' },
                description: { type: 'string' },
              },
              required: ['label'],
            },
          },
          multiSelect: { type: 'boolean' },
        },
        required: ['question', 'options'],
      },
    };
    pi.registerTool({
      ...(described || fallback),
      name: 'ask_user_question',
      async execute(_toolCallId, params, signal) {
        const options = Array.isArray(params?.options) ? params.options : [];
        if (options.length < 2) {
          return {
            content: [
              {
                type: 'text',
                text: 'ask_user_question requires at least two concrete options. Call it again with options, using an "Other / Something else" option if the user may need to type a custom answer.',
              },
            ],
            details: { answered: false, invalid: true, reason: 'missing_options' },
          };
        }
        // M6: raw params through, full envelope back — the host service is
        // the single behavior home (real pi-tools definition).
        return services.questions.request(params, signal);
      },
    });
  },
};
