import { EventEmitter } from 'node:events';
import { EndBehaviorType, entersState, joinVoiceChannel, VoiceConnectionStatus } from '@discordjs/voice';
import prism from 'prism-media';
import { PcmMixer } from './pcm-mixer.js';
import { SegmentedMp3Writer } from './segmented-writer.js';

export class ChannelRecorder extends EventEmitter {
  constructor({ channel, recordingsDir, voiceGroup }) {
    super();
    this.channel = channel;
    this.recordingsDir = recordingsDir;
    this.voiceGroup = voiceGroup;
    this.connection = null;
    this.writer = null;
    this.mixer = null;
    this.streams = new Map();
    this.stopping = false;
    this.stopPromise = null;
    this.onSpeakingStart = this.onSpeakingStart.bind(this);
    this.onConnectionError = (error) => this.fail(error);
  }

  async start() {
    this.connection = joinVoiceChannel({
      channelId: this.channel.id,
      guildId: this.channel.guild.id,
      group: this.voiceGroup,
      adapterCreator: this.channel.guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: true,
    });

    try {
      await entersState(this.connection, VoiceConnectionStatus.Ready, 30_000);
      this.writer = new SegmentedMp3Writer({
        recordingsDir: this.recordingsDir,
        guildId: this.channel.guild.id,
        channelId: this.channel.id,
        channelName: this.channel.name,
      });
      this.writer.on('failure', (error) => this.fail(error));
      await this.writer.start();

      this.mixer = new PcmMixer(
        (frame) => this.writer.write(frame),
        (error) => this.fail(error),
      );
      this.mixer.start();
      this.connection.receiver.speaking.on('start', this.onSpeakingStart);
      this.connection.on('error', this.onConnectionError);
      this.connection.on('stateChange', (_oldState, newState) => {
        if (newState.status === VoiceConnectionStatus.Disconnected && !this.stopping) {
          this.fail(new Error(`Bot lost its voice connection to channel "${this.channel.name}"`));
        }
      });
    } catch (error) {
      await this.stop().catch((stopError) => {
        this.emit('failure', stopError);
      });
      throw error;
    }
  }

  onSpeakingStart(userId) {
    if (this.stopping || this.streams.has(userId)) return;

    const opusStream = this.connection.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: 1000 },
    });
    const decoder = new prism.opus.Decoder({ rate: 48_000, channels: 2, frameSize: 960 });
    const onPcm = (pcm) => this.mixer?.push(userId, pcm);
    const onStreamEnd = () => {
      this.mixer?.removeUser(userId);
      this.streams.delete(userId);
    };
    const onStreamError = (error) => this.fail(error);

    this.streams.set(userId, { opusStream, decoder });
    decoder.on('data', onPcm);
    decoder.once('end', onStreamEnd);
    decoder.on('error', onStreamError);
    opusStream.on('error', onStreamError);
    opusStream.pipe(decoder);
  }

  fail(error) {
    if (this.stopping) return;
    this.emit('failure', error);
    this.stop().catch((stopError) => this.emit('failure', stopError));
  }

  stop() {
    if (this.stopPromise) return this.stopPromise;
    this.stopping = true;
    this.stopPromise = (async () => {
      if (this.connection) {
        this.connection.receiver.speaking.off('start', this.onSpeakingStart);
        this.connection.off('error', this.onConnectionError);
      }

      for (const { opusStream, decoder } of this.streams.values()) {
        opusStream.destroy();
        decoder.destroy();
      }
      this.streams.clear();
      this.mixer?.stop();

      let writerError;
      try {
        await this.writer?.stop();
      } catch (error) {
        writerError = error;
      } finally {
        this.connection?.destroy();
      }
      if (writerError) throw writerError;
    })();
    return this.stopPromise;
  }
}
