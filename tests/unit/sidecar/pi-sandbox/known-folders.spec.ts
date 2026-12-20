import { describe, expect, it } from 'vitest';
import path from 'node:path';
import {
  parseXdgUserDirs,
  resolveBuiltInRoots,
  resolveKnownFolders,
  resolveProjectRoot,
  resolveTempRoots,
} from '../../../../src-tauri/sidecar/engine/pi-sandbox/known-folders.mjs';

const HOME = '/Users/example';

function existsIn(set: string[]) {
  return (p: string) => set.includes(p);
}

describe('known-folders (#587 Phase C, D2)', () => {
  it('resolves the existing Desktop/Documents/Downloads on macOS and omits missing ones', () => {
    const folders = resolveKnownFolders({
      home: HOME,
      platform: 'darwin',
      exists: existsIn([path.join(HOME, 'Desktop'), path.join(HOME, 'Downloads')]),
    });
    expect(folders).toEqual({
      desktop: path.join(HOME, 'Desktop'),
      downloads: path.join(HOME, 'Downloads'),
    });
  });

  it('never creates anything — a missing folder is simply absent', () => {
    expect(resolveKnownFolders({ home: HOME, platform: 'win32', exists: () => false })).toEqual({});
  });

  it('honours XDG user-dirs on Linux and falls back to the defaults for unset keys', () => {
    const xdg = 'XDG_DESKTOP_DIR="$HOME/Schreibtisch"\nXDG_DOWNLOAD_DIR="/data/dl"\nXDG_MUSIC_DIR="$HOME/Music"\n';
    const folders = resolveKnownFolders({
      home: HOME,
      platform: 'linux',
      readFile: () => xdg,
      exists: existsIn([path.join(HOME, 'Schreibtisch'), '/data/dl', path.join(HOME, 'Documents')]),
    });
    expect(folders).toEqual({
      desktop: path.join(HOME, 'Schreibtisch'),
      documents: path.join(HOME, 'Documents'),
      downloads: '/data/dl',
    });
  });

  it('drops a known folder that resolves to the home directory itself', () => {
    const folders = resolveKnownFolders({
      home: HOME,
      platform: 'linux',
      readFile: () => 'XDG_DESKTOP_DIR="$HOME"\n',
      exists: () => true,
    });
    expect(folders.desktop).toBeUndefined();
    expect(folders.documents).toBe(path.join(HOME, 'Documents'));
  });

  it('parseXdgUserDirs ignores relative and malformed values', () => {
    expect(parseXdgUserDirs('XDG_DESKTOP_DIR="Desktop"\nXDG_DOCUMENTS_DIR=$HOME/Docs\ngarbage', HOME)).toEqual({
      documents: path.join(HOME, 'Docs'),
    });
  });

  it('temp roots include os.tmpdir(), its canonical form, and the classic aliases per platform', () => {
    expect(
      resolveTempRoots({
        platform: 'darwin',
        tmp: '/var/folders/x/T',
        exists: () => true,
        realpath: () => '/private/var/folders/x/T',
      }),
    ).toEqual(['/var/folders/x/T', '/private/var/folders/x/T', '/tmp', '/private/tmp']);
    expect(resolveTempRoots({ platform: 'linux', tmp: '/tmp', exists: () => true, realpath: (p: string) => p })).toEqual(['/tmp']);
    expect(
      resolveTempRoots({ platform: 'win32', tmp: 'C:\\Temp', exists: () => true, realpath: (p: string) => p }),
    ).toEqual(['C:\\Temp']);
  });

  it('built-in write roots = vault + temp + existing personal folders; read roots are a superset', () => {
    const roots = resolveBuiltInRoots({
      vault: '/Users/example/Orion',
      home: HOME,
      platform: 'darwin',
      deps: {
        tmp: '/var/folders/x/T',
        realpath: () => '/private/var/folders/x/T',
        exists: existsIn([path.join(HOME, 'Documents'), '/var/folders/x/T']),
      },
    });
    expect(roots.write).toEqual([
      '/Users/example/Orion',
      '/var/folders/x/T',
      '/private/var/folders/x/T',
      '/tmp',
      '/private/tmp',
      path.join(HOME, 'Documents'),
    ]);
    for (const w of roots.write) expect(roots.read).toContain(w);
    expect(roots.read).toContain(path.join(HOME, '.config'));
    expect(roots.knownFolders).toEqual({ documents: path.join(HOME, 'Documents') });
    // The home directory itself is never a root.
    expect(roots.write).not.toContain(HOME);
    expect(roots.read).not.toContain(HOME);
  });
});

// Item 3 (2026-11 permission audit): the session's project cwd is a Sandboxed
// read+write root — but never a root broad enough to swallow the home dir.
describe('resolveProjectRoot', () => {
  const identity = (p: string) => p;

  it('accepts an absolute project folder outside every built-in root', () => {
    expect(resolveProjectRoot('/Users/example/code/app', { home: HOME, realpath: identity })).toBe(
      '/Users/example/code/app',
    );
  });

  it('returns the canonical (realpath) form', () => {
    const realpath = (p: string) => (p === '/link/app' ? '/real/app' : p);
    expect(resolveProjectRoot('/link/app', { home: HOME, realpath })).toBe('/real/app');
  });

  it.each([
    ['the filesystem root', '/'],
    ['the home dir itself', HOME],
    ['the home dir with a trailing slash', `${HOME}/`],
    ['an ancestor of the home dir', '/Users'],
    ['a relative path', 'code/app'],
    ['an empty value', ''],
  ])('rejects %s', (_label, cwd) => {
    expect(resolveProjectRoot(cwd, { home: HOME, realpath: identity })).toBeNull();
  });

  it('rejects a path whose canonical form is the home dir', () => {
    const realpath = (p: string) => (p === '/link/home' ? HOME : p);
    expect(resolveProjectRoot('/link/home', { home: HOME, realpath })).toBeNull();
  });
});
