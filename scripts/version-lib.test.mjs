import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareDshVersions,
  formatProjectVersion,
  parseProjectVersion,
} from './version-lib.mjs';

test('parses base and revision project versions', () => {
  assert.deepEqual(parseProjectVersion('0.3.0-rc.5'), {
    version: '0.3.0-rc.5',
    dshVersion: '0.3.0-rc.5',
    revision: 0,
  });
  assert.deepEqual(parseProjectVersion('v0.3.0-rc.5-r1'), {
    version: '0.3.0-rc.5-r1',
    dshVersion: '0.3.0-rc.5',
    revision: 1,
  });
  assert.deepEqual(parseProjectVersion('dsh-v1.2.3-r12'), {
    version: '1.2.3-r12',
    dshVersion: '1.2.3',
    revision: 12,
  });
  assert.equal(parseProjectVersion('0.3.0-rc.5-r0'), null);
  assert.equal(parseProjectVersion('not-a-version'), null);
});

test('formats project versions', () => {
  assert.equal(formatProjectVersion('0.3.0-rc.5'), '0.3.0-rc.5');
  assert.equal(formatProjectVersion('0.3.0-rc.5', 1), '0.3.0-rc.5-r1');
});

test('compares DSH versions with SemVer precedence', () => {
  assert.ok(compareDshVersions('0.4.0-rc.1', '0.3.0-rc.5') > 0);
  assert.throws(() => compareDshVersions('0.3.0-rc.5', '0.3.0-rc.5-r1'));
  assert.ok(compareDshVersions('0.3.0-rc.10', '0.3.0-rc.5') > 0);
  assert.ok(compareDshVersions('0.3.0', '0.3.0-rc.5') > 0);
  assert.equal(compareDshVersions('v0.3.0-rc.5', '0.3.0-rc.5'), 0);
});
