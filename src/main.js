import 'dotenv/config';
import { Client, GatewayIntentBits, PermissionFlagsBits } from 'discord.js';
import { DEFAULT_IDLE_CHANNEL_ID, parseExcludedChannelIds } from './channel-policy.js';
import { RecordingCoordinator } from './coordinator.js';

function readConfig() {
  const tokens = (process.env.DISCORD_BOT_TOKENS ?? '')
    .split(',')
    .map((token) => token.trim())
    .filter(Boolean);
  const guildId = process.env.DISCORD_GUILD_ID?.trim();
  const idleChannelId = process.env.IDLE_CHANNEL_ID?.trim() || DEFAULT_IDLE_CHANNEL_ID;
  const excludedChannelIds = parseExcludedChannelIds(
    idleChannelId,
    process.env.EXCLUDED_CHANNEL_IDS ?? '',
  );
  const recordingsDir = process.env.RECORDINGS_DIR?.trim() || './recordings';

  if (tokens.length === 0) throw new Error('Set at least one token in DISCORD_BOT_TOKENS');
  if (!guildId || !/^\d{17,20}$/.test(guildId)) {
    throw new Error('Set DISCORD_GUILD_ID to the target Discord server ID');
  }
  if (!/^\d{17,20}$/.test(idleChannelId)) {
    throw new Error('IDLE_CHANNEL_ID must be a Discord voice channel ID');
  }
  if (new Set(tokens).size !== tokens.length) {
    throw new Error('DISCORD_BOT_TOKENS contains duplicate tokens');
  }

  return { tokens, guildId, idleChannelId, excludedChannelIds, recordingsDir };
}

async function loginClient(token, index) {
  const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates];
  if (index === 0) {
    intents.push(GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent);
  }
  const client = new Client({
    intents,
  });
  client.on('error', (error) => console.error(`[bot-${index + 1}] Discord client error:`, error));

  try {
    await new Promise((resolve, reject) => {
      client.once('clientReady', resolve);
      client.login(token).catch(reject);
    });
    console.info(`[bot-${index + 1}] logged in as ${client.user.tag}`);
    return client;
  } catch (error) {
    client.destroy();
    throw error;
  }
}

async function main() {
  const config = readConfig();
  const outcomes = await Promise.allSettled(config.tokens.map(loginClient));
  const clients = outcomes.filter((outcome) => outcome.status === 'fulfilled').map((outcome) => outcome.value);
  const failedLogin = outcomes.find((outcome) => outcome.status === 'rejected');
  if (failedLogin) {
    for (const client of clients) client.destroy();
    throw failedLogin.reason;
  }

  const coordinator = new RecordingCoordinator({ ...config, clients });
  try {
    await coordinator.start();
  } catch (error) {
    await coordinator.stop();
    for (const client of clients) client.destroy();
    throw error;
  }
  console.info(`Voice recorder is monitoring server ${config.guildId} with ${clients.length} bot(s)`);

  const onMessageCreate = async (message) => {
    if (message.guildId !== config.guildId || message.author.bot) return;
    const command = message.content.trim().toLowerCase();
    if (!['ugcvoice!leave', 'ugcvoice!leaveall'].includes(command)) return;

    const reply = (content) => message
      .reply(content)
      .catch((error) => console.error(`[command] could not reply to ${command}: ${error.stack ?? error}`));

    if (!message.member?.permissions.has(PermissionFlagsBits.Administrator)) {
      await reply('Bu komutu icra etməyə səlahiyyətiniz çatmır.');
      return;
    }

    if (command === 'ugcvoice!leave') {
      const voiceChannelId = monitor.guilds.cache
        .get(config.guildId)
        ?.voiceStates.cache.get(message.author.id)
        ?.channelId;
      if (!voiceChannelId) {
        await reply('Səs kanalında deyilsiniz.');
        return;
      }

      try {
        const leftCount = await coordinator.leaveChannel(voiceChannelId);
        await reply(
          leftCount > 0
            ? 'Səs kanalınızdakı bot kanaldan çıxarıldı.'
            : 'Səs kanalınızda çıxarıla bilən səs botu yoxdur.',
        );
      } catch (error) {
        console.error(`[command] ${command} failed: ${error.stack ?? error}`);
        await reply('Botu səs kanalından çıxarmaq mümkün olmadı.');
      }
      return;
    }

    try {
      await coordinator.leaveAll();
      await reply('Bütün səs botları standart gözləmə kanalına keçirildi.');
    } catch (error) {
      console.error(`[command] ${command} failed: ${error.stack ?? error}`);
      await reply('Botları standart gözləmə kanalına keçirmək mümkün olmadı.');
    }
  };
  const monitor = clients[0];
  monitor.on('messageCreate', onMessageCreate);

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.info(`Received ${signal}; finishing recordings`);
    monitor.off('messageCreate', onMessageCreate);
    await coordinator.stop();
    for (const client of clients) client.destroy();
    process.exitCode = 0;
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error(error.stack ?? error);
  process.exitCode = 1;
});
