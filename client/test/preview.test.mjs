import test from 'node:test';
import assert from 'node:assert/strict';
import { chromiumArgs } from '../bin/preview.mjs';

test('preview browser gets virtual time and can load external resources', () => {
  const args = chromiumArgs({ profile: '/tmp/profile', destination: '/tmp/shot.png', url: 'http://127.0.0.1:1234/' });
  assert.ok(args.includes('--virtual-time-budget=5000'));
  assert.ok(!args.some(arg => arg.startsWith('--host-resolver-rules=')));
  assert.equal(args.at(-1), 'http://127.0.0.1:1234/');
});
