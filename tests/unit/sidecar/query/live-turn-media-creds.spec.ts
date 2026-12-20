import { beforeEach, describe, expect, it } from 'vitest';

import {
  registerTurnMediaCredsGetter,
  unregisterTurnMediaCredsGetter,
  resolveTurnMediaCredsPath,
  _resetTurnMediaCredsGettersForTests,
} from '../../../../src-tauri/sidecar/query/live-turn-media-creds.mjs';

describe('live-turn-media-creds leases', () => {
  beforeEach(() => {
    _resetTurnMediaCredsGettersForTests();
  });

  it('older cleanup cannot delete a newer owner for the same conversation id', () => {
    const firstLease = registerTurnMediaCredsGetter(
      'conv_x',
      () => '/tmp/older.json',
    );
    const secondLease = registerTurnMediaCredsGetter(
      'conv_x',
      () => '/tmp/newer.json',
    );

    expect(resolveTurnMediaCredsPath('conv_x')).toBe('/tmp/newer.json');
    expect(unregisterTurnMediaCredsGetter('conv_x', firstLease)).toBe(false);
    expect(resolveTurnMediaCredsPath('conv_x')).toBe('/tmp/newer.json');
    expect(unregisterTurnMediaCredsGetter('conv_x', secondLease)).toBe(true);
    expect(resolveTurnMediaCredsPath('conv_x')).toBeNull();
  });

  it('a lease can only remove its own current registration', () => {
    const lease = registerTurnMediaCredsGetter(
      'conv_y',
      () => '/tmp/current.json',
    );

    expect(resolveTurnMediaCredsPath('conv_y')).toBe('/tmp/current.json');
    expect(unregisterTurnMediaCredsGetter('conv_y', lease)).toBe(true);
    expect(resolveTurnMediaCredsPath('conv_y')).toBeNull();
  });
});
