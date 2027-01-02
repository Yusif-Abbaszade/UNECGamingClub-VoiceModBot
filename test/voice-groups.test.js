import assert from 'node:assert/strict';
import test from 'node:test';
import { joinVoiceChannel } from '@discordjs/voice';
import { RecordingCoordinator } from '../src/coordinator.js';

test('allows separate bot connections in the same server using unique voice groups', () => {
  const adapterCreator = () => ({
    sendPayload: () => true,
    destroy: () => {},
  });
  const first = joinVoiceChannel({
    guildId: '111111111111111111',
    channelId: '222222222222222222',
    group: 'voice-recorder-bot-1',
    adapterCreator,
  });
  const second = joinVoiceChannel({
    guildId: '111111111111111111',
    channelId: '222222222222222222',
    group: 'voice-recorder-bot-2',
    adapterCreator,
  });

  try {
    assert.notEqual(first, second);
  } finally {
    first.destroy();
    second.destroy();
  }
});

test('leaveChannel disconnects only the bot in the requested voice channel', async () => {
  const clients = [{ user: { id: '111111111111111111' } }, { user: { id: '222222222222222222' } }];
  const coordinator = new RecordingCoordinator({
    clients,
    guildId: '333333333333333333',
    idleChannelId: '444444444444444444',
    recordingsDir: './recordings',
    logger: { error() {} },
  });
  const [firstWorker, secondWorker] = coordinator.workers;
  let firstStopped = false;
  let secondStopped = false;
  const recordingKey = '333333333333333333:555555555555555555';
  firstWorker.key = recordingKey;
  firstWorker.recorder = {
    channel: { id: '555555555555555555' },
    stop: async () => { firstStopped = true; },
  };
  secondWorker.key = '333333333333333333:666666666666666666';
  secondWorker.recorder = { stop: async () => { secondStopped = true; } };
  coordinator.activeChannels.set(recordingKey, {});

  const leftCount = await coordinator.leaveChannel('555555555555555555');

  assert.equal(leftCount, 1);
  assert.equal(firstStopped, true);
  assert.equal(secondStopped, false);
  assert.equal(coordinator.failedChannels.has(recordingKey), true);
  assert.equal(firstWorker.key, null);
  assert.equal(secondWorker.key, '333333333333333333:666666666666666666');
});

test('leaveAll returns every bot to the default idle voice channel', async () => {
  const clients = [{ user: { id: '111111111111111111' } }, { user: { id: '222222222222222222' } }];
  const coordinator = new RecordingCoordinator({
    clients,
    guildId: '333333333333333333',
    idleChannelId: '444444444444444444',
    recordingsDir: './recordings',
    logger: { error() {} },
  });
  const [recordingWorker, idleWorker] = coordinator.workers;
  let recordingStopped = false;
  const recordingKey = '333333333333333333:555555555555555555';
  recordingWorker.key = recordingKey;
  recordingWorker.recorder = { stop: async () => { recordingStopped = true; } };
  idleWorker.parkedConnection = { destroy() {} };
  coordinator.activeChannels.set(recordingKey, {});
  const parkedWorkers = [];
  coordinator.parkWorker = async (worker) => parkedWorkers.push(worker);

  await coordinator.leaveAll();

  assert.equal(recordingStopped, true);
  assert.equal(coordinator.failedChannels.has(recordingKey), true);
  assert.equal(recordingWorker.key, null);
  assert.equal(idleWorker.key, null);
  assert.deepEqual(parkedWorkers, [recordingWorker, idleWorker]);
});
