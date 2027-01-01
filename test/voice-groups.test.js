import assert from 'node:assert/strict';
import test from 'node:test';
import { joinVoiceChannel } from '@discordjs/voice';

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
