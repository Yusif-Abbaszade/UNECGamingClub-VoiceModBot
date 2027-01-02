import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ChannelType } from 'discord.js';
import { allocateRecordingPath, formatBakuDate, sanitizeChannelName } from '../src/filenames.js';
import { PcmMixer } from '../src/pcm-mixer.js';
import {
  DEFAULT_EXCLUDED_CATEGORY_IDS,
  DEFAULT_EXCLUDED_CHANNEL_IDS,
  isRecordableVoiceChannel,
  parseExcludedChannelIds,
} from '../src/channel-policy.js';

test('formats the filename date in Azerbaijan time across a UTC date boundary', () => {
  assert.equal(formatBakuDate(Date.parse('2025-12-31T20:30:00.000Z')), '01.01.2026');
});

test('sanitizes Discord channel names for Windows and Linux paths', () => {
  assert.equal(sanitizeChannelName('voice / kanal'), 'voice-kanal');
  assert.equal(sanitizeChannelName('...'), 'voicekanal');
});

test('allocates the requested daily filename and adds numeric suffixes without overwriting', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'voice-recorder-test-'));
  try {
    const timestamp = Date.parse('2026-01-01T08:00:00.000Z');
    const first = await allocateRecordingPath(directory, timestamp, 'voicekanal');
    assert.equal(path.basename(first), '01.01.2026-voicekanal.mp3');
    await writeFile(first, 'first');

    const second = await allocateRecordingPath(directory, timestamp, 'voicekanal');
    assert.equal(path.basename(second), '01.01.2026-voicekanal-02.mp3');
    await writeFile(second, 'second');

    const third = await allocateRecordingPath(directory, timestamp, 'voicekanal');
    assert.equal(path.basename(third), '01.01.2026-voicekanal-03.mp3');
    assert.equal((await readdir(directory)).length, 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('mixes concurrent speaker frames without clipping', () => {
  const errors = [];
  const mixer = new PcmMixer(() => {}, (error) => errors.push(error));
  const first = Buffer.alloc(3840);
  const second = Buffer.alloc(3840);
  for (let offset = 0; offset < first.length; offset += 2) {
    first.writeInt16LE(20_000, offset);
    second.writeInt16LE(10_000, offset);
  }

  mixer.push('speaker-1', first);
  mixer.push('speaker-2', second);
  const output = mixer.mixFrame();

  assert.equal(output.readInt16LE(0), 15_000);
  assert.equal(errors.length, 0);
});

test('outputs silence when no speaker frame is available', () => {
  const mixer = new PcmMixer(() => {}, () => {});
  assert.deepEqual(mixer.mixFrame(), Buffer.alloc(3840));
});

test('excludes the idle and explicitly blocked voice channels from recording', () => {
  const excluded = parseExcludedChannelIds('1547924314316083281');
  assert.deepEqual(excluded, DEFAULT_EXCLUDED_CHANNEL_IDS);
  assert.ok(excluded.includes('1548061547593469973'));
});

test('excludes voice channels under the private-room category', () => {
  const [categoryId] = DEFAULT_EXCLUDED_CATEGORY_IDS;
  assert.equal(
    isRecordableVoiceChannel({
      id: '222222222222222222',
      type: ChannelType.GuildVoice,
      parentId: categoryId,
    }),
    false,
  );
  assert.equal(
    isRecordableVoiceChannel({
      id: '333333333333333333',
      type: ChannelType.GuildStageVoice,
      parentId: null,
    }),
    true,
  );
});
