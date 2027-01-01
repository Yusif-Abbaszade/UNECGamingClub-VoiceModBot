const FRAME_SIZE = 960 * 2 * 2;
const SAMPLE_COUNT = FRAME_SIZE / 2;
const MAX_QUEUED_FRAMES = 100;

export class PcmMixer {
  constructor(writeFrame, onError, intervalMs = 20) {
    this.writeFrame = writeFrame;
    this.onError = onError;
    this.intervalMs = intervalMs;
    this.pending = new Map();
    this.frames = new Map();
    this.timer = null;
  }

  start() {
    if (this.timer) throw new Error('PCM mixer is already running');
    this.timer = setInterval(() => {
      try {
        this.writeFrame(this.mixFrame());
      } catch (error) {
        this.onError(error);
      }
    }, this.intervalMs);
  }

  push(userId, pcm) {
    const pending = Buffer.concat([this.pending.get(userId) ?? Buffer.alloc(0), pcm]);
    let offset = 0;
    let userFrames = this.frames.get(userId);

    if (!userFrames) {
      userFrames = [];
      this.frames.set(userId, userFrames);
    }

    while (pending.length - offset >= FRAME_SIZE) {
      userFrames.push(pending.subarray(offset, offset + FRAME_SIZE));
      offset += FRAME_SIZE;
    }

    if (userFrames.length > MAX_QUEUED_FRAMES) {
      userFrames.splice(0, userFrames.length - MAX_QUEUED_FRAMES);
      this.onError(new Error(`Audio queue overflow for Discord user ${userId}; oldest frames were dropped`));
    }

    this.pending.set(userId, pending.subarray(offset));
  }

  removeUser(userId) {
    this.pending.delete(userId);
  }

  mixFrame() {
    const mixed = Buffer.alloc(FRAME_SIZE);
    const sums = new Int32Array(SAMPLE_COUNT);
    let contributors = 0;

    for (const [userId, queue] of this.frames) {
      const frame = queue.shift();
      if (!frame) {
        if (queue.length === 0) this.frames.delete(userId);
        continue;
      }

      contributors += 1;
      for (let sample = 0; sample < SAMPLE_COUNT; sample += 1) {
        sums[sample] += frame.readInt16LE(sample * 2);
      }

      if (queue.length === 0) this.frames.delete(userId);
    }

    if (contributors === 0) return mixed;

    for (let sample = 0; sample < SAMPLE_COUNT; sample += 1) {
      const value = Math.round(sums[sample] / contributors);
      mixed.writeInt16LE(Math.max(-32768, Math.min(32767, value)), sample * 2);
    }

    return mixed;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.pending.clear();
    this.frames.clear();
  }
}
