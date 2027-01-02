import { ChannelType } from 'discord.js';

export const DEFAULT_IDLE_CHANNEL_ID = '1547924314316083281';

export const DEFAULT_EXCLUDED_CHANNEL_IDS = Object.freeze([
  DEFAULT_IDLE_CHANNEL_ID,
  '1548061547593469973',
]);

export const DEFAULT_EXCLUDED_CATEGORY_IDS = Object.freeze([
  '1547763195794423888',
]);

const defaultExcludedChannelIdSet = new Set(DEFAULT_EXCLUDED_CHANNEL_IDS);
const defaultExcludedCategoryIdSet = new Set(DEFAULT_EXCLUDED_CATEGORY_IDS);

export function isRecordableVoiceChannel(
  channel,
  excludedChannelIds = defaultExcludedChannelIdSet,
  excludedCategoryIds = defaultExcludedCategoryIdSet,
) {
  return (
    [ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(channel.type) &&
    !excludedChannelIds.has(channel.id) &&
    !excludedCategoryIds.has(channel.parentId)
  );
}

export function parseExcludedChannelIds(idleChannelId, configuredIds = '') {
  const ids = new Set([
    ...DEFAULT_EXCLUDED_CHANNEL_IDS,
    idleChannelId,
    ...configuredIds.split(',').map((id) => id.trim()).filter(Boolean),
  ]);

  for (const id of ids) {
    if (!/^\d{17,20}$/.test(id)) {
      throw new Error(`Invalid excluded Discord channel ID: ${id}`);
    }
  }

  return [...ids];
}
