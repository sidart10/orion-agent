'use client';

interface LaunchpadStartersProps {
  onSend?: (message: string) => void;
  onDraft?: (message: string) => void;
}

const STARTERS = [
  {
    label: "Start a project I've been putting off",
    draft: "Help me start a project I've been putting off.",
  },
  {
    label: 'Make a plan for this week',
    draft: 'Help me make a practical plan for this week.',
  },
  {
    label: 'Organize my open loops',
    draft: 'Help me organize my open loops and decide what matters next.',
  },
  {
    label: 'What can you actually do?',
    send: 'What can you actually do for me in Orion?',
  },
];

export function LaunchpadStarters({ onSend, onDraft }: LaunchpadStartersProps) {
  return (
    <section className="grid gap-2.5 md:grid-cols-2" aria-label="Starter prompts">
      {STARTERS.map((starter) => (
        <button
          key={starter.label}
          type="button"
          onClick={() => {
            if (starter.send) {
              onSend?.(starter.send);
            } else if (starter.draft) {
              onDraft?.(starter.draft);
            }
          }}
          className="border border-orion-border bg-orion-surface px-4 py-3 text-left text-[13px] text-orion-fg transition-colors hover:border-orion-border-strong hover:bg-orion-bg-secondary"
        >
          {starter.label}
        </button>
      ))}
    </section>
  );
}
