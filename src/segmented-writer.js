import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { allocateRecordingPath, sanitizeChannelName } from './filenames.js';

const SEGMENT_SECONDS = 6 * 60 * 60;

export class SegmentedMp3Writer extends EventEmitter {
  constructor({ recordingsDir, guildId, channelId, channelName, sessionStartedAt = Date.now() }) {
    super();
    this.directory = path.join(
      recordingsDir,
      guildId,
      `${channelId}-${sanitizeChannelName(channelName)}`,
    );
    this.tempDirectory = path.join(this.directory, `.recording-${randomUUID()}`);
    this.channelName = channelName;
    this.sessionStartedAt = sessionStartedAt;
    this.child = null;
    this.pollTimer = null;
    this.finalizing = Promise.resolve();
    this.failure = null;
    this.stopping = false;
    this.stopPromise = null;
    this.closePromise = null;
  }

  async start() {
    await mkdir(this.tempDirectory, { recursive: true });
    const outputPattern = path.join(this.tempDirectory, 'part-%06d.mp3');
    const args = [
      '-hide_banner',
      '-loglevel', 'warning',
      '-f', 's16le',
      '-ar', '48000',
      '-ac', '2',
      '-i', 'pipe:0',
      '-c:a', 'libmp3lame',
      '-b:a', '128k',
      '-f', 'segment',
      '-segment_time', String(SEGMENT_SECONDS),
      '-segment_format', 'mp3',
      '-segment_start_number', '0',
      outputPattern,
    ];

    this.child = spawn(ffmpegPath, args, {
      stdio: ['pipe', 'ignore', 'pipe'],
      env: { ...process.env, TZ: 'Asia/Baku' },
    });

    let stderr = '';
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-4000);
    });
    this.closePromise = new Promise((resolve) => {
      this.child.once('close', (code, signal) => resolve({ code, signal, stderr }));
    });
    this.child.once('error', (error) => this.fail(error));

    await new Promise((resolve, reject) => {
      this.child.once('spawn', resolve);
      this.child.once('error', reject);
    });

    this.pollTimer = setInterval(() => {
      this.scheduleFinalize(false).catch((error) => this.fail(error));
    }, 5000);
  }

  write(frame) {
    if (this.failure) throw this.failure;
    if (this.stopping || !this.child?.stdin.writable) {
      throw new Error('FFmpeg audio input is not writable');
    }

    const accepted = this.child.stdin.write(frame);
    if (!accepted && this.child.stdin.writableLength > 2 * 1024 * 1024) {
      throw new Error('FFmpeg audio input is falling behind; stopping this recording to avoid memory growth');
    }
  }

  scheduleFinalize(all) {
    this.finalizing = this.finalizing.then(() => this.finalizeSegments(all));
    return this.finalizing;
  }

  async finalizeSegments(all) {
    const names = await readdir(this.tempDirectory);
    const indexes = names
      .map((name) => name.match(/^part-(\d{6})\.mp3$/))
      .filter(Boolean)
      .map((match) => Number(match[1]));
    if (indexes.length === 0) return;

    const activeIndex = all ? -1 : Math.max(...indexes);
    for (const index of indexes.sort((left, right) => left - right)) {
      if (index === activeIndex) continue;
      const source = path.join(this.tempDirectory, `part-${String(index).padStart(6, '0')}.mp3`);
      const partStart = this.sessionStartedAt + index * SEGMENT_SECONDS * 1000;
      const destination = await allocateRecordingPath(this.directory, partStart, this.channelName);
      await rename(source, destination);
    }
  }

  fail(error) {
    if (this.failure || this.stopping) return;
    this.failure = error;
    this.emit('failure', error);
  }

  stop() {
    if (this.stopPromise) return this.stopPromise;
    this.stopping = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;

    this.stopPromise = (async () => {
      if (this.child?.stdin.writable) this.child.stdin.end();
      const exit = this.closePromise ? await this.closePromise : { code: 0, stderr: '' };
      await this.scheduleFinalize(true);

      if (exit.code !== 0 && !this.failure) {
        this.failure = new Error(`FFmpeg exited with code ${exit.code ?? exit.signal}: ${exit.stderr.trim()}`);
      }

      if (!this.failure) await rm(this.tempDirectory, { recursive: true, force: true });
      if (this.failure) throw this.failure;
    })();
    return this.stopPromise;
  }
}
