import { ChannelType } from 'discord.js';
import { entersState, joinVoiceChannel, VoiceConnectionStatus } from '@discordjs/voice';
import {
  DEFAULT_EXCLUDED_CATEGORY_IDS,
  DEFAULT_EXCLUDED_CHANNEL_IDS,
  isRecordableVoiceChannel,
} from './channel-policy.js';
import { ChannelRecorder } from './recorder.js';

function channelKey(guildId, channelId) {
  return `${guildId}:${channelId}`;
}

export class RecordingCoordinator {
  constructor({
    clients,
    guildId,
    idleChannelId,
    excludedChannelIds = DEFAULT_EXCLUDED_CHANNEL_IDS,
    recordingsDir,
    logger = console,
  }) {
    this.clients = clients;
    this.monitor = clients[0];
    this.guildId = guildId;
    this.idleChannelId = idleChannelId;
    this.excludedChannelIds = new Set([...excludedChannelIds, idleChannelId]);
    this.excludedCategoryIds = new Set(DEFAULT_EXCLUDED_CATEGORY_IDS);
    this.recordingsDir = recordingsDir;
    this.logger = logger;
    this.workers = clients.map((client, index) => ({
      client,
      name: `bot-${index + 1}`,
      voiceGroup: `voice-recorder-${client.user.id}`,
      key: null,
      recorder: null,
      parkedConnection: null,
      parkingPromise: null,
    }));
    this.activeChannels = new Map();
    this.failedChannels = new Set();
    this.reconcileChain = Promise.resolve();
    this.stopping = false;
    this.lastQueuedCount = 0;
    this.onVoiceStateUpdate = this.onVoiceStateUpdate.bind(this);
  }

  async start() {
    const guild = await this.fetchGuild(this.monitor, 'bot-1');
    await guild.channels.fetch();
    const idleChannel = guild.channels.cache.get(this.idleChannelId);
    if (!idleChannel || idleChannel.type !== ChannelType.GuildVoice) {
      throw new Error(`IDLE_CHANNEL_ID ${this.idleChannelId} is not a voice channel in server ${this.guildId}`);
    }
    await Promise.all(this.workers.map((worker) => this.parkWorker(worker)));
    this.monitor.on('voiceStateUpdate', this.onVoiceStateUpdate);
    await this.enqueueReconcile();
  }

  async fetchGuild(client, botName) {
    try {
      return await client.guilds.fetch(this.guildId);
    } catch (error) {
      if (error.code === 10004) {
        throw new Error(
          `${botName} cannot access server ${this.guildId}. Check DISCORD_GUILD_ID and invite this bot to that server.`,
          { cause: error },
        );
      }
      throw error;
    }
  }

  onVoiceStateUpdate(oldState, newState) {
    if (oldState.guild.id !== this.guildId && newState.guild.id !== this.guildId) return;
    this.enqueueReconcile();
  }

  enqueueReconcile() {
    if (this.stopping) return this.reconcileChain;
    this.reconcileChain = this.reconcileChain
      .then(() => this.reconcile())
      .catch((error) => this.logger.error(`[coordinator] ${error.stack ?? error}`));
    return this.reconcileChain;
  }

  async reconcile() {
    const guild = this.monitor.guilds.cache.get(this.guildId);
    if (!guild) throw new Error(`Configured guild ${this.guildId} is not available to the first bot`);

    const channels = [...guild.channels.cache.values()].filter((channel) =>
      isRecordableVoiceChannel(channel, this.excludedChannelIds, this.excludedCategoryIds),
    );
    const active = new Map();
    for (const channel of channels) {
      const humans = [...guild.voiceStates.cache.values()].filter(
        (state) =>
          state.channelId === channel.id &&
          state.member?.user?.bot !== true &&
          this.monitor.users.cache.get(state.id)?.bot !== true,
      ).length;
      if (humans > 0) active.set(channelKey(guild.id, channel.id), channel);
    }

    const now = Date.now();
    for (const [key, channel] of active) {
      if (!this.activeChannels.has(key)) {
        this.activeChannels.set(key, { channel, activatedAt: now });
      } else {
        this.activeChannels.get(key).channel = channel;
      }
    }

    for (const key of this.activeChannels.keys()) {
      if (!active.has(key)) {
        this.activeChannels.delete(key);
        this.failedChannels.delete(key);
      }
    }

    const stops = this.workers
      .filter((worker) => worker.key && !active.has(worker.key))
      .map(async (worker) => {
        this.logger.info(`[${worker.name}] stopping: voice channel became empty`);
        await this.stopWorker(worker);
      });
    await Promise.all(stops);

    const assigned = new Set(this.workers.map((worker) => worker.key).filter(Boolean));
    const waiting = [...this.activeChannels.entries()]
      .filter(([key]) => !assigned.has(key) && !this.failedChannels.has(key))
      .sort((left, right) => left[1].activatedAt - right[1].activatedAt);
    const freeWorkers = this.workers.filter((worker) => !worker.key);

    await Promise.all(
      freeWorkers.slice(0, waiting.length).map(async (worker, index) => {
        const [key, entry] = waiting[index];
        worker.key = key;
        try {
          const guildForWorker = await this.fetchGuild(worker.client, worker.name);
          const channel = await guildForWorker.channels.fetch(entry.channel.id);
          if (!channel) throw new Error(`Channel ${entry.channel.id} is not visible to ${worker.name}`);

          this.unparkWorker(worker);
          const recorder = new ChannelRecorder({
            channel,
            recordingsDir: this.recordingsDir,
            voiceGroup: worker.voiceGroup,
          });
          worker.recorder = recorder;
          recorder.on('failure', (error) => {
            this.logger.error(`[${worker.name}] recording failed for "${channel.name}": ${error.stack ?? error}`);
            this.failedChannels.add(key);
            this.stopWorker(worker)
              .catch((stopError) => this.logger.error(`[${worker.name}] stop failed: ${stopError.stack ?? stopError}`))
              .finally(() => this.enqueueReconcile());
          });
          await recorder.start();
          this.logger.info(`[${worker.name}] recording started: ${channel.name}`);
        } catch (error) {
          this.failedChannels.add(key);
          this.logger.error(`[${worker.name}] could not start recording: ${error.stack ?? error}`);
          await this.stopWorker(worker);
        }
      }),
    );

    const queued = [...this.activeChannels.keys()].filter(
      (key) => !this.workers.some((worker) => worker.key === key) && !this.failedChannels.has(key),
    );
    if (queued.length > 0 && queued.length !== this.lastQueuedCount) {
      this.logger.warn(`${queued.length} active voice channel(s) are waiting for an available bot; audio is not recorded while queued`);
    }
    this.lastQueuedCount = queued.length;
  }

  async stopWorker(worker, { park = true } = {}) {
    const recorder = worker.recorder;
    worker.recorder = null;
    worker.key = null;
    let failure;
    try {
      await recorder?.stop();
    } catch (error) {
      failure = error;
    }

    this.unparkWorker(worker);
    if (park && !this.stopping) {
      try {
        await this.parkWorker(worker);
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure) throw failure;
  }

  getWorkerChannelId(worker) {
    const voiceChannelId = worker.client.guilds?.cache
      .get(this.guildId)
      ?.voiceStates.cache.get(worker.client.user.id)
      ?.channelId;
    return (
      voiceChannelId ??
      worker.recorder?.channel?.id ??
      worker.parkedConnection?.joinConfig.channelId ??
      worker.key?.slice(worker.key.indexOf(':') + 1) ??
      null
    );
  }

  async leaveChannel(channelId) {
    const leave = this.reconcileChain.then(async () => {
      const workers = this.workers.filter(
        (worker) => this.getWorkerChannelId(worker) === channelId,
      );
      for (const worker of workers) {
        if (worker.key) this.failedChannels.add(worker.key);
      }
      await Promise.all(
        workers.map((worker) => this.stopWorker(worker, { park: false })),
      );
      return workers.length;
    });
    this.reconcileChain = leave.catch((error) => {
      this.logger.error(`[coordinator] could not leave voice channel ${channelId}: ${error.stack ?? error}`);
    });
    return leave;
  }

  async leaveAll() {
    const leave = this.reconcileChain.then(async () => {
      for (const key of this.activeChannels.keys()) this.failedChannels.add(key);
      await Promise.all(
        this.workers.map((worker) => this.stopWorker(worker)),
      );
    });
    this.reconcileChain = leave.catch((error) => {
      this.logger.error(`[coordinator] could not leave voice channels: ${error.stack ?? error}`);
    });
    await leave;
  }

  parkWorker(worker) {
    if (this.stopping || worker.key) return Promise.resolve();
    if (worker.parkingPromise) return worker.parkingPromise;
    if (worker.parkedConnection?.state.status === VoiceConnectionStatus.Ready) {
      return Promise.resolve();
    }
    this.unparkWorker(worker);

    worker.parkingPromise = (async () => {
      const guild = await this.fetchGuild(worker.client, worker.name);
      const channel = await guild.channels.fetch(this.idleChannelId);
      if (!channel || channel.type !== ChannelType.GuildVoice) {
        throw new Error(`Idle voice channel ${this.idleChannelId} is unavailable to ${worker.name}`);
      }

      const connection = joinVoiceChannel({
        channelId: channel.id,
        guildId: guild.id,
        group: worker.voiceGroup,
        adapterCreator: guild.voiceAdapterCreator,
        selfDeaf: true,
        selfMute: true,
      });
      worker.parkedConnection = connection;
      connection.on('error', (error) => {
        this.logger.error(`[${worker.name}] idle-channel connection error: ${error.stack ?? error}`);
      });

      try {
        await entersState(connection, VoiceConnectionStatus.Ready, 30_000);
        connection.on('stateChange', (_oldState, newState) => {
          if (
            newState.status !== VoiceConnectionStatus.Disconnected ||
            this.stopping ||
            worker.key ||
            worker.parkedConnection !== connection
          ) return;
          this.logger.warn(`[${worker.name}] disconnected from the idle voice channel; reconnecting`);
          const retry = setTimeout(() => {
            if (worker.parkedConnection !== connection || worker.key || this.stopping) return;
            this.unparkWorker(worker);
            this.parkWorker(worker).catch((error) => {
              this.logger.error(`[${worker.name}] could not rejoin the idle voice channel: ${error.stack ?? error}`);
            });
          }, 5000);
          retry.unref();
        });
        this.logger.info(`[${worker.name}] waiting in idle voice channel`);
      } catch (error) {
        this.unparkWorker(worker);
        throw error;
      }
    })().finally(() => {
      worker.parkingPromise = null;
    });
    return worker.parkingPromise;
  }

  unparkWorker(worker) {
    const connection = worker.parkedConnection;
    worker.parkedConnection = null;
    connection?.destroy();
  }

  async stop() {
    this.stopping = true;
    this.monitor.off('voiceStateUpdate', this.onVoiceStateUpdate);
    await this.reconcileChain;
    await Promise.all(
      this.workers.map(async (worker) => {
        try {
          await this.stopWorker(worker);
        } catch (error) {
          this.logger.error(`[${worker.name}] stop failed: ${error.stack ?? error}`);
        }
      }),
    );
  }
}
