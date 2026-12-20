import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LaunchpadStarters } from '@/components/chat/LaunchpadStarters';

describe('LaunchpadStarters', () => {
  it('renders the four new-user starter prompts', () => {
    render(<LaunchpadStarters />);

    expect(screen.getByRole('button', { name: "Start a project I've been putting off" })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Make a plan for this week' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Organize my open loops' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'What can you actually do?' })).toBeInTheDocument();
  });

  it('drafts project/planning starters and sends the capability question', () => {
    const onDraft = vi.fn();
    const onSend = vi.fn();
    render(<LaunchpadStarters onDraft={onDraft} onSend={onSend} />);

    fireEvent.click(screen.getByRole('button', { name: "Start a project I've been putting off" }));
    expect(onDraft).toHaveBeenCalledWith("Help me start a project I've been putting off.");

    fireEvent.click(screen.getByRole('button', { name: 'What can you actually do?' }));
    expect(onSend).toHaveBeenCalledWith('What can you actually do for me in Orion?');
  });
});
