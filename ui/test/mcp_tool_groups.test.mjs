// npm run test:ui — a server's tools in Settings → Developer (ui/js/settings_values.js): which of the two
// permission groups each is in, the value a group shows, and the one patch a bulk change saves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { toolGroup, toolPolicy, groupPolicy, policyPatch } from '../js/settings_values.js';

test('a tool is read-only only when it says so; one that says nothing or may destroy can write', () => {
  assert.equal(toolGroup({ name: 'list', read_only: true, destructive: false }), 'read');
  assert.equal(toolGroup({ name: 'add', read_only: false, destructive: false }), 'write');
  assert.equal(toolGroup({ name: 'plain' }), 'write');
  assert.equal(toolGroup({ name: 'wipe', read_only: false, destructive: true }), 'write');
  // both hints at once (mcp.rs never sends that): the risk wins
  assert.equal(toolGroup({ name: 'odd', read_only: true, destructive: true }), 'write');
});

const tools = [{ name: 'a' }, { name: 'b' }, { name: 'c' }];

test('a group shows the value its tools share, "ask" for none set, else mixed', () => {
  assert.equal(toolPolicy(undefined, 'srv', tools[0]), 'ask');
  assert.equal(groupPolicy({}, 'srv', tools), 'ask');
  assert.equal(groupPolicy({ 'srv/a': 'allow', 'srv/b': 'allow', 'srv/c': 'allow', 'other/a': 'deny' }, 'srv', tools), 'allow');
  assert.equal(groupPolicy({ 'srv/a': 'ask' }, 'srv', tools), 'ask', 'one set to the default is the same as none set');
  assert.equal(groupPolicy({ 'srv/b': 'deny' }, 'srv', tools), 'mixed');
  assert.equal(groupPolicy({ 'srv/a': 'allow', 'srv/b': 'deny', 'srv/c': 'deny' }, 'srv', tools), 'mixed');
});

test('a bulk change is one patch of every tool of the group and nothing else', () => {
  assert.deepEqual(policyPatch('srv', tools, 'deny'), { 'srv/a': 'deny', 'srv/b': 'deny', 'srv/c': 'deny' });
  assert.deepEqual(policyPatch('srv', [tools[1]], 'allow'), { 'srv/b': 'allow' });
  assert.deepEqual(policyPatch('srv', [], 'allow'), {});
});
