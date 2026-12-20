import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PermissionExpanded } from '@/components/chat/permission';
import {
  createBashRequest,
  createEditRequest,
  createGenericToolRequest,
  createGrepRequest,
  createHighDangerRequest,
  createLowDangerRequest,
  createReadRequest,
  createWebFetchRequest,
  createWebSearchRequest,
  createWriteRequest,
} from '../../../../utils/permission-mocks';

function renderExpanded(request = createLowDangerRequest(), onAllowAlways = vi.fn()) {
  render(
    <PermissionExpanded
      request={request}
      onCollapse={vi.fn()}
      onAllow={vi.fn()}
      onDeny={vi.fn()}
      onAllowAlways={onAllowAlways}
    />,
  );
  return { onAllowAlways };
}

describe('PermissionExpanded', () => {
  it.each([
    ['Bash', createBashRequest('pwd'), 'bash-preview'],
    ['Write', createWriteRequest('/tmp/a', 'a'), 'file-preview'],
    ['Edit', createEditRequest('/tmp/a', 'a', 'b'), 'file-preview'],
    ['Read', createReadRequest('/tmp/a'), 'file-preview'],
    ['Grep', createGrepRequest('needle', '/tmp'), 'grep-preview'],
    ['WebFetch', createWebFetchRequest('https://example.com'), 'web-preview'],
    ['WebSearch', createWebSearchRequest('orion'), 'web-preview'],
    ['unknown', createGenericToolRequest('CustomTool', { key: 'value' }), 'generic-tool-preview'],
  ])('routes %s to its supported preview', (_name, request, testId) => {
    renderExpanded(request);
    expect(screen.getByTestId(testId)).toBeInTheDocument();
  });

  it('renders preview, header, actions, and high-danger warning', () => {
    renderExpanded(createHighDangerRequest());
    expect(screen.getByTestId('permission-header')).toBeInTheDocument();
    expect(screen.getByTestId('bash-preview')).toBeInTheDocument();
    expect(screen.getByTestId('danger-warning')).toBeInTheDocument();
    expect(screen.getByTestId('permission-actions')).toBeInTheDocument();
  });

  // ─── #587 Phase C (D2): local-filesystem prompts ─────────────────────────
  describe('path prompts (resourceObligations)', () => {
    const pathRequest = () => {
      const request = createGenericToolRequest('pi-sandbox-write', {
        filePath: '/Users/me/Pictures/out.png',
        reason: 'path outside the Sandboxed access roots',
      });
      request.projectPath = '/workspace/project';
      request.resourceObligations = [
        {
          capability: 'write',
          presentedPath: '~/Pictures/out.png',
          resolvedPath: '/Users/me/Pictures/out.png',
          kind: 'file',
          scopes: ['once'],
          targets: [],
        },
      ];
      return request;
    };

    it('renders the resource preview with capability + canonical path instead of the generic JSON blob', () => {
      renderExpanded(pathRequest());
      expect(screen.getByTestId('resource-preview')).toBeInTheDocument();
      expect(screen.queryByTestId('generic-tool-preview')).not.toBeInTheDocument();
      expect(screen.getByTestId('resource-capability')).toHaveTextContent('Write');
      expect(screen.getByTestId('resource-path')).toHaveTextContent('/Users/me/Pictures/out.png');
      expect(screen.getByTestId('resource-presented-path')).toHaveTextContent('~/Pictures/out.png');
      expect(screen.getByTestId('resource-reason')).toHaveTextContent(/outside the Sandboxed access roots/);
      expect(screen.getByTestId('resource-reason')).toHaveTextContent(/this one action only/);
    });

    it('shows a human tool label rather than the synthetic id', () => {
      renderExpanded(pathRequest());
      expect(screen.getByTestId('permission-tool-badge')).toHaveTextContent('File write');
    });

    it('offers Allow once only — no "Always allow" split-button for a once-only obligation', () => {
      const { onAllowAlways } = renderExpanded(pathRequest());
      expect(screen.queryByTestId('permission-allow-menu-trigger')).not.toBeInTheDocument();
      expect(screen.queryByTestId('permission-allow-always-item')).not.toBeInTheDocument();
      expect(onAllowAlways).not.toHaveBeenCalled();
    });

    // ─── #587 Phase C2 (D2): durable, operation-bound path grants ────────────
    describe('durable path grants (scopes once + project + global)', () => {
      const durableRequest = () => {
        const request = pathRequest();
        request.resourceObligations![0].scopes = ['once', 'project', 'global'];
        request.resourceObligations![0].targets = ['file', 'directory'];
        return request;
      };

      it('a folder obligation is only ever offered as itself (no "this file", caption names the folder)', async () => {
        const request = durableRequest();
        request.resourceObligations = [
          {
            capability: 'read',
            presentedPath: '~/Projects/foo',
            resolvedPath: '/Users/me/Projects/foo',
            kind: 'directory',
            scopes: ['once', 'project', 'global'],
            targets: ['directory'],
          },
        ];
        const { onAllowAlways } = renderExpanded(request);
        const user = userEvent.setup();
        await user.click(screen.getByTestId('permission-allow-menu-trigger'));
        expect(screen.queryByTestId('permission-allow-item-file')).not.toBeInTheDocument();
        const folder = screen.getByTestId('permission-allow-item-folder');
        expect(folder).toHaveTextContent('foo and everything inside');
        expect(folder).not.toHaveTextContent('Projects and');
        await user.click(folder);
        expect(onAllowAlways).toHaveBeenCalledWith('project', 'directory');
      });

      it('a file directly under the home dir offers the file only (never the whole home)', async () => {
        const request = durableRequest();
        request.resourceObligations![0].resolvedPath = '/Users/me/todo.md';
        request.resourceObligations![0].targets = ['file'];
        renderExpanded(request);
        const user = userEvent.setup();
        await user.click(screen.getByTestId('permission-allow-menu-trigger'));
        expect(screen.getByTestId('permission-allow-item-file')).toBeInTheDocument();
        expect(screen.queryByTestId('permission-allow-item-folder')).not.toBeInTheDocument();
        expect(screen.queryByTestId('permission-allow-item-folder-global')).not.toBeInTheDocument();
      });

      it('an MCP TOOL prompt that names a path keeps the tool-wide "Always allow" (a tool rule), never a path grant', async () => {
        const request = createGenericToolRequest('mcp__fs__write_file', { path: 'notes/a.md' });
        request.projectPath = '/workspace/project';
        request.resourceObligations = [
          { capability: 'write', presentedPath: 'notes/a.md', resolvedPath: '/workspace/project/notes/a.md', kind: 'file', scopes: ['once'], targets: [] },
        ];
        const { onAllowAlways } = renderExpanded(request);
        expect(screen.getByTestId('resource-preview')).toBeInTheDocument();
        const user = userEvent.setup();
        await user.click(screen.getByTestId('permission-allow-menu-trigger'));
        expect(screen.queryByTestId('permission-allow-item-file')).not.toBeInTheDocument();
        await user.click(screen.getByTestId('permission-allow-always-item'));
        expect(onAllowAlways).toHaveBeenCalledWith('project');
      });

      it('a synthetic sandbox prompt with no grantable target (shell) is Allow once only', () => {
        const request = createGenericToolRequest('pi-sandbox-bash', { command: 'rm -rf build' });
        request.projectPath = '/workspace/project';
        renderExpanded(request);
        expect(screen.queryByTestId('permission-allow-menu-trigger')).not.toBeInTheDocument();
      });

      it('never renders the tool-wide "Always allow" items for a path prompt', async () => {
        renderExpanded(durableRequest());
        const user = userEvent.setup();
        await user.click(screen.getByTestId('permission-allow-menu-trigger'));
        expect(screen.queryByTestId('permission-allow-always-item')).not.toBeInTheDocument();
        expect(screen.queryByTestId('permission-allow-always-global-item')).not.toBeInTheDocument();
        expect(screen.getByTestId('permission-allow-once-item')).toBeInTheDocument();
      });

      it('"Always allow this file" persists the exact resource in the project (target=file)', async () => {
        const { onAllowAlways } = renderExpanded(durableRequest());
        const user = userEvent.setup();
        await user.click(screen.getByTestId('permission-allow-menu-trigger'));
        const item = screen.getByTestId('permission-allow-item-file');
        expect(item).toHaveTextContent('Always allow this file');
        expect(item).toHaveTextContent('out.png');
        expect(item).toHaveTextContent(/Write access only, in this project/);
        await user.click(item);
        expect(onAllowAlways).toHaveBeenCalledWith('project', 'file');
      });

      it('"Always allow this folder" persists the parent folder (target=directory) and names it', async () => {
        const { onAllowAlways } = renderExpanded(durableRequest());
        const user = userEvent.setup();
        await user.click(screen.getByTestId('permission-allow-menu-trigger'));
        const item = screen.getByTestId('permission-allow-item-folder');
        expect(item).toHaveTextContent('Always allow this folder');
        expect(item).toHaveTextContent('Pictures');
        await user.click(item);
        expect(onAllowAlways).toHaveBeenCalledWith('project', 'directory');
      });

      it('"everywhere" is the explicit second gesture and only for the folder', async () => {
        const { onAllowAlways } = renderExpanded(durableRequest());
        const user = userEvent.setup();
        await user.click(screen.getByTestId('permission-allow-menu-trigger'));
        await user.click(screen.getByTestId('permission-allow-item-folder-global'));
        expect(onAllowAlways).toHaveBeenCalledWith('global', 'directory');
        expect(screen.queryByTestId('permission-allow-item-file-global')).not.toBeInTheDocument();
      });

      it('without a project the default scope is global and no separate "everywhere" item exists', async () => {
        const request = durableRequest();
        request.projectPath = undefined;
        const { onAllowAlways } = renderExpanded(request);
        const user = userEvent.setup();
        await user.click(screen.getByTestId('permission-allow-menu-trigger'));
        expect(screen.queryByTestId('permission-allow-item-folder-global')).not.toBeInTheDocument();
        expect(screen.getByTestId('permission-allow-item-file')).toHaveTextContent(/everywhere/);
        await user.click(screen.getByTestId('permission-allow-item-file'));
        expect(onAllowAlways).toHaveBeenCalledWith('global', 'file');
      });

      it('a multi-resource prompt only offers scopes EVERY obligation offers, and pluralizes', async () => {
        const request = durableRequest();
        request.resourceObligations = [
          { capability: 'read', presentedPath: 'a.txt', resolvedPath: '/workspace/project/a.txt', kind: 'file', scopes: ['once', 'project'], targets: ['file', 'directory'] },
          { capability: 'write', presentedPath: '/elsewhere/b.txt', resolvedPath: '/elsewhere/b.txt', kind: 'file', scopes: ['once', 'project', 'global'], targets: ['file', 'directory'] },
        ];
        const { onAllowAlways } = renderExpanded(request);
        const user = userEvent.setup();
        await user.click(screen.getByTestId('permission-allow-menu-trigger'));
        expect(screen.queryByTestId('permission-allow-item-folder-global')).not.toBeInTheDocument();
        const files = screen.getByTestId('permission-allow-item-file');
        expect(files).toHaveTextContent('Always allow these files');
        expect(files).toHaveTextContent(/Read \+ write access only/);
        await user.click(screen.getByTestId('permission-allow-item-folder'));
        expect(onAllowAlways).toHaveBeenCalledWith('project', 'directory');
      });

      it('explains that Always allow saves a revocable grant for exactly this operation', () => {
        renderExpanded(durableRequest());
        expect(screen.getByTestId('resource-reason')).toHaveTextContent(/exactly this operation/);
        expect(screen.getByTestId('resource-reason')).not.toHaveTextContent(/this one action only/);
      });
    });

    it('a multi-resource call (copy) lists every obligation', () => {
      const request = pathRequest();
      request.resourceObligations = [
        { capability: 'read', presentedPath: 'a.txt', resolvedPath: '/workspace/project/a.txt', scopes: ['once'] },
        { capability: 'write', presentedPath: '/elsewhere/b.txt', resolvedPath: '/elsewhere/b.txt', scopes: ['once'] },
      ];
      renderExpanded(request);
      const capabilities = screen.getAllByTestId('resource-capability').map((el) => el.textContent);
      expect(capabilities).toEqual(['Read', 'Write']);
    });

    it('offers the ▾ menu when the runtime offers a durable scope', () => {
      const request = pathRequest();
      request.resourceObligations![0].scopes = ['once', 'project'];
      request.resourceObligations![0].targets = ['file', 'directory'];
      renderExpanded(request);
      expect(screen.getByTestId('permission-allow-menu-trigger')).toBeInTheDocument();
    });
  });

  // A synthetic sandbox prompt (the bridge's `pi-sandbox-*` tools) is
  // invocation-scoped: canUseTool ignores saved tool rules for it, so a
  // persisted "Always allow" would be inert. Offer Allow once only.
  it.each(['pi-sandbox-bash', 'pi-sandbox-network'])(
    'offers Allow once only for the synthetic %s prompt (no inert tool rule)',
    (toolName) => {
      renderExpanded(
        createGenericToolRequest(toolName, { command: 'ls', reason: 'OS sandbox not available' }),
      );
      expect(screen.queryByTestId('permission-allow-menu-trigger')).not.toBeInTheDocument();
    },
  );

  it('does not expose dead folder-memory UI', () => {
    renderExpanded();
    expect(screen.queryByTestId('folder-permission-option')).not.toBeInTheDocument();
  });

  it('defaults Always allow to project and labels global separately', async () => {
    const request = createHighDangerRequest();
    request.projectPath = '/workspace/project';
    const { onAllowAlways } = renderExpanded(request);
    const user = userEvent.setup();
    await user.click(screen.getByTestId('permission-allow-menu-trigger'));
    await user.click(screen.getByTestId('permission-allow-always-item'));
    expect(onAllowAlways).toHaveBeenCalledWith('project');
  });

  it('routes the explicit global persistent action', async () => {
    const request = createHighDangerRequest();
    request.projectPath = '/workspace/project';
    const { onAllowAlways } = renderExpanded(request);
    const user = userEvent.setup();
    await user.click(screen.getByTestId('permission-allow-menu-trigger'));
    await user.click(screen.getByTestId('permission-allow-always-global-item'));
    expect(onAllowAlways).toHaveBeenCalledWith('global');
  });

  it('uses global persistence when there is no project', async () => {
    const request = createHighDangerRequest();
    delete request.projectPath;
    const { onAllowAlways } = renderExpanded(request);
    const user = userEvent.setup();
    await user.click(screen.getByTestId('permission-allow-menu-trigger'));
    await user.click(screen.getByTestId('permission-allow-always-item'));
    expect(onAllowAlways).toHaveBeenCalledWith('global');
    expect(screen.queryByTestId('permission-allow-always-global-item')).not.toBeInTheDocument();
  });

  it('routes collapse, allow-once, and deny callbacks', async () => {
    const onCollapse = vi.fn();
    const onAllow = vi.fn();
    const onDeny = vi.fn();
    const user = userEvent.setup();
    render(
      <PermissionExpanded
        request={createLowDangerRequest()}
        onCollapse={onCollapse}
        onAllow={onAllow}
        onDeny={onDeny}
        onAllowAlways={vi.fn()}
      />,
    );
    await user.click(screen.getByTestId('permission-collapse-toggle'));
    await user.click(screen.getByTestId('permission-allow-button'));
    await user.click(screen.getByTestId('permission-deny-button'));
    expect(onCollapse).toHaveBeenCalledOnce();
    expect(onAllow).toHaveBeenCalledOnce();
    expect(onDeny).toHaveBeenCalledOnce();
  });

  it('keeps the web-search opt-in surface', () => {
    renderExpanded(createWebSearchRequest('orion'));
    expect(screen.getByTestId('web-search-opt-in')).toBeInTheDocument();
  });
});
