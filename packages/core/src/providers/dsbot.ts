// Copyright (C) 2026 tommy0103 and contributors.
// SPDX-License-Identifier: AGPL-3.0-only

// DS Bot provider adapter: an independent source over the same DSH session
// format (see docs/adr/0014). DS Bot writes its sessions to ~/.ds-bot/sessions
// with native DSH layout, but the two are separate products: this adapter
// publishes its own `dsbot` source namespace and id prefix so it can be
// indexed beside the native DeepSeek Harness source without collisions.

import { homedir } from 'node:os';
import { join } from 'node:path';

import { createDshProvider } from './deepseek.ts';

import type { ProviderAdapter } from './types.ts';

export function createDsBotProvider({
  rootDir = join(homedir(), '.ds-bot', 'sessions'),
}: { rootDir?: string } = {}): ProviderAdapter {
  return createDshProvider({
    source: 'dsbot',
    displayName: 'DS Bot',
    vendor: 'Fei2411',
    color: '#0f8a7e',
    indexVersionMarker: '__dsbot_canonical_transcript_v5__',
    defaultRoot: rootDir,
    // Cross-bot relays are the DS Bot conversation; the kickoff instruction
    // stays harness context (see the family's user/message projection).
    relayBotMessagesVisible: true,
  });
}
