import test from 'node:test';
import assert from 'node:assert/strict';
import { chromiumArgs } from '../bin/preview.mjs';

test('preview browser gets virtual time and blocks external network by default', () => {
  const args = chromiumArgs({ profile: '/tmp/profile', destination: '/tmp/shot.png', url: 'http://127.0.0.1:1234/' });
  assert.ok(args.includes('--virtual-time-budget=5000'));
  assert.ok(args.includes('--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'));
  assert.equal(args.at(-1), 'http://127.0.0.1:1234/');
});

test('preview browser can opt into external network explicitly', () => {
  const args = chromiumArgs({ profile: '/tmp/profile', destination: '/tmp/shot.png', url: 'http://127.0.0.1:1234/', allowNetwork: true });
  assert.ok(!args.some(arg => arg.startsWith('--host-resolver-rules=')));
  assert.ok(args.includes('--virtual-time-budget=5000'));
});
