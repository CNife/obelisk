// Copyright (C) 2026 tommy0103 and contributors.
// SPDX-License-Identifier: AGPL-3.0-only

// DS Bot is an independent source over the DSH session format. These tests
// cover its identity/source namespace, relay visibility, raw lookup, and
// coexistence with the native DeepSeek Harness source in one database.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { createDsBotProvider } from '../packages/core/src/providers/dsbot.ts';
import { createDeepseekProvider } from '../packages/core/src/providers/deepseek.ts';
import { persist } from '../packages/core/src/persist.ts';
import { assertHarnessConformance } from './harness-conformance.mjs';
import { makeTempDir } from './temp-dirs.mjs';

const SCHEMA = readFileSync(new URL('../packages/core/src/schema.sql', import.meta.url), 'utf8');
const V4_FIXTURE = fileURLToPath(new URL('./fixtures/deepseek/sessions/--dsh-v4--/v4-basic/session.v4.jsonl', import.meta.url));

function drain(gen) {
  const values = [];
  let step = gen.next();
  while (!step.done) { values.push(step.value); step = gen.next(); }
  return { values, ret: step.value };
}

function freshDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  return db;
}

function writeV4Fixture(sessionsDir) {
  const dir = join(sessionsDir, '--dsh-v4--', 'v4-basic');
  mkdirSync(dir, { recursive: true });
  copyFileSync(V4_FIXTURE, join(dir, 'session.v4.jsonl'));
  return sessionsDir;
}

function writeRelaySession(sessionsDir, id = 'relay-session') {
  const dir = join(sessionsDir, '--tmp-dsbot-project--', id);
  mkdirSync(dir, { recursive: true });
  const header = { type: 'session', version: 4, id, createdAt: 1753005600000, cwd: '/tmp/dsbot-project', delegationDepth: 0 };
  const user = (seq, text, source, nativeId) => ({
    type: 'user/message', seq, time: 1753005600000 + seq * 1000,
    data: { content: [{ type: 'text', text }], source, role: 'user', id: nativeId },
  });
  const events = [
    user(1, 'person line', { kind: 'user' }, 'm-user'),
    user(2, 'relay reply', { kind: 'bot', form: 'relay', role: 'reply', senderName: 'Ops' }, 'm-reply'),
    user(3, 'relay request', { kind: 'bot', form: 'relay', role: 'request', senderName: 'Ops' }, 'm-request'),
    user(4, 'team setup', { kind: 'bot', form: 'relay', role: 'kickoff' }, 'm-kickoff'),
    user(5, 'runtime context', { kind: 'runtime-context' }, 'm-context'),
  ];
  writeFileSync(join(dir, 'session.v4.jsonl'), [header, ...events].map((event) => JSON.stringify(event)).join('\n') + '\n');
  return sessionsDir;
}

test('descriptor, identity marker, and default root identify the dsbot source', () => {
  const provider = createDsBotProvider();
  assert.equal(provider.name, 'dsbot');
  assert.deepEqual(provider.descriptor, {
    id: 'dsbot',
    name: 'DS Bot',
    vendor: 'Fei2411',
    defaultRoot: join(homedir(), '.ds-bot', 'sessions'),
    color: '#0f8a7e',
  });
  assert.equal(provider.indexVersionMarker, '__dsbot_canonical_transcript_v5__');
  assert.deepEqual(provider.watchTargets('/custom/dsbot'), [{ kind: 'tree', path: '/custom/dsbot' }]);
});

test('discovers the real v4 artifact under the dsbot identity and conforms', () => {
  const root = writeV4Fixture(makeTempDir('obelisk-dsbot-v4-'));
  const provider = createDsBotProvider({ rootDir: root });
  const units = provider.discover({ lastCursor: () => null });
  assert.equal(units.length, 1);
  assert.match(units[0].sessionId, /^dsbot:/);

  const records = drain(provider.parse(units[0], null)).values;
  assertHarnessConformance(records);
  const session = records.find((record) => record.kind === 'session');
  assert.equal(session.source, 'dsbot');
  assert.equal(session.id, units[0].sessionId);
  for (const message of records.filter((record) => record.kind === 'message')) {
    assert.equal(message.source, 'dsbot');
    assert.match(message.uuid, /^dsbot:/);
  }

  const message = records.find((record) => record.kind === 'message' && record.text === 'please read a.ts');
  const raw = provider.raw({ source: 'dsbot', messageUuid: message.uuid, session: null, agentId: null });
  assert.ok(raw.text.includes('please read a.ts'), 'raw lookup scans the dsbot root');
});

test('DS Bot relays are visible conversation; kickoff and harness context stay meta', () => {
  const root = writeRelaySession(makeTempDir('obelisk-dsbot-relay-'));
  const dsbot = createDsBotProvider({ rootDir: root });
  const unit = dsbot.discover({ lastCursor: () => null })[0];
  const records = drain(dsbot.parse(unit, null)).values;
  assertHarnessConformance(records);
  const byText = new Map(records.filter((record) => record.kind === 'message').map((record) => [record.text, record]));

  for (const text of ['person line', 'relay reply', 'relay request']) {
    assert.equal(byText.get(text).is_meta, 0, `${text} is conversation`);
    assert.equal(byText.get(text).harness_kind, null);
  }
  for (const text of ['team setup', 'runtime context']) {
    assert.equal(byText.get(text).is_meta, 1, `${text} is harness context`);
    assert.equal(byText.get(text).harness_kind, 'reminder');
  }

  // The native DeepSeek source keeps its original rule: every non-user
  // producer is harness context.
  const deepseek = createDeepseekProvider({ rootDir: root });
  const deepseekUnit = deepseek.discover({ lastCursor: () => null })[0];
  const deepseekMessages = drain(deepseek.parse(deepseekUnit, null)).values
    .filter((record) => record.kind === 'message');
  for (const message of deepseekMessages) {
    if (message.text === 'person line') continue;
    assert.equal(message.is_meta, 1);
    assert.equal(message.harness_kind, 'reminder');
  }
});

test('deepseek and dsbot index the same native ids side by side without collisions', () => {
  const deepseekRoot = writeV4Fixture(makeTempDir('obelisk-shared-native-'));
  const dsbotRoot = writeV4Fixture(makeTempDir('obelisk-shared-dsbot-'));
  const deepseek = createDeepseekProvider({ rootDir: deepseekRoot });
  const dsbot = createDsBotProvider({ rootDir: dsbotRoot });
  const deepseekUnit = deepseek.discover({ lastCursor: () => null })[0];
  const dsbotUnit = dsbot.discover({ lastCursor: () => null })[0];
  assert.notEqual(deepseekUnit.sessionId, dsbotUnit.sessionId);
  assert.match(deepseekUnit.sessionId, /^deepseek:/);
  assert.match(dsbotUnit.sessionId, /^dsbot:/);

  const db = freshDb();
  persist(db, deepseekUnit, deepseek.parse(deepseekUnit, null));
  persist(db, dsbotUnit, dsbot.parse(dsbotUnit, null));
  const sessions = db.prepare('SELECT id, source FROM sessions ORDER BY source').all();
  assert.deepEqual(sessions.map((session) => session.source), ['deepseek', 'dsbot']);
  const uuidPrefixes = new Set(db.prepare('SELECT uuid FROM messages').all().map((row) => row.uuid.split(':')[0]));
  assert.deepEqual([...uuidPrefixes].sort(), ['deepseek', 'dsbot']);
  db.close();
});
