const {randomUUID} = require('node:crypto');
const {invalid} = require('./session-buffer.cjs');
const {hasSilkHeader, isAmr, isMp3, isWav} = require('./speech-encoder.cjs');
const silk = require('./vendor/silk-wasm.cjs');

const VOICE_BYTES = 4 * 1024 * 1024;
const SAMPLE_RATE = 16_000;
const AUDIO_SECONDS = 60;
const PCM_LIMIT = SAMPLE_RATE * AUDIO_SECONDS * 2;
const AUDIO_CHARS = 160_000;
const TTL = 120_000;
const MAX_CLIPS = 32;
const MAX_CACHED_BYTES = 24 * 1024 * 1024;
const VIDEO_FORMATS = 'mov,matroska,avi,mpegts,flv,mpeg,ogg,asf';

function wrapWav(pcm) {
  if (!Buffer.isBuffer(pcm) || !pcm.length || pcm.length % 2 || pcm.length > PCM_LIMIT) return;
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function silkPrefix(bytes) {
  let offset = bytes[0] === 2 ? 10 : 9;
  const start = offset;
  for (let packets = 0; packets < AUDIO_SECONDS * 50 && offset + 2 <= bytes.length; packets++) {
    const length = bytes.readUInt16LE(offset);
    if (length === 0xffff) break;
    if (length > 4096 || offset + 2 + length > bytes.length) return;
    offset += 2 + length;
  }
  if (offset > start) return bytes.subarray(0, offset);
}

function voiceFormat(bytes) {
  if (isWav(bytes)) return 'wav';
  if (isAmr(bytes)) return 'amr';
  if (bytes.toString('ascii', 0, 4) === 'OggS') return 'ogg';
  if (bytes.toString('ascii', 4, 8) === 'ftyp') return 'mov';
  if (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) return 'aac';
  if (isMp3(bytes)) return 'mp3';
}

async function decodeVoice(bytes, toPcm) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > VOICE_BYTES) return;
  if (hasSilkHeader(bytes)) {
    const prefix = silkPrefix(bytes);
    if (!prefix) return;
    const decoded = await silk.decode(prefix, SAMPLE_RATE);
    return wrapWav(Buffer.from(decoded.data).subarray(0, PCM_LIMIT));
  }
  const format = voiceFormat(bytes);
  if (format) return wrapWav(await toPcm(format));
}

async function extractPcm(file, formats, deadline, run) {
  const timeout = Math.min(2800, deadline - Date.now());
  if (timeout <= 0) return;
  const {stdout} = await run('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error',
    '-max_alloc', '67108864', '-threads', '1', '-protocol_whitelist', 'file,pipe',
    '-format_whitelist', formats, '-i', file, '-map', '0:a:0', '-vn', '-sn', '-dn',
    '-t', String(AUDIO_SECONDS), '-ac', '1', '-ar', String(SAMPLE_RATE), '-c:a', 'pcm_s16le',
    '-f', 's16le', 'pipe:1'], {timeout, windowsHide: true, shell: false, maxBuffer: PCM_LIMIT + 4096, encoding: 'buffer'});
  if (Buffer.isBuffer(stdout)) return stdout.subarray(0, PCM_LIMIT);
}

class InboundAudio {
  constructor({now = Date.now} = {}) {
    this.now = now;
    this.clips = new Map();
    this.totalBytes = 0;
    this.expiry = setInterval(() => this.prune(), 15_000);
    this.expiry.unref();
  }

  remove(id) {
    this.totalBytes -= this.clips.get(id).bytes.length;
    this.clips.delete(id);
  }

  prune() {
    const now = this.now();
    for (const [id, clip] of this.clips) {
      if (clip.expires <= now || !clip.allowed()) this.remove(id);
    }
  }

  put(bytes, kind, speaker, source, key, roomKey, allowed) {
    if (!Buffer.isBuffer(bytes) || bytes.length <= 44 || bytes.length > PCM_LIMIT + 44 || !allowed()) return;
    this.prune();
    while (this.clips.size >= MAX_CLIPS || this.totalBytes + bytes.length > MAX_CACHED_BYTES) {
      this.remove(this.clips.keys().next().value);
    }
    const id = randomUUID();
    const ref = {id, kind, ...(speaker ? {speaker} : {})};
    this.clips.set(id, {ref, source: {id, ...source}, key, roomKey, bytes, allowed, expires: this.now() + TTL});
    this.totalBytes += bytes.length;
    return ref;
  }

  forMessage(key) {
    this.prune();
    const clips = [...this.clips.values()].filter(clip => clip.key === key);
    return {audioRefs: clips.map(clip => clip.ref), audioSources: clips.map(clip => clip.source)};
  }

  chunk({id, offset}) {
    this.prune();
    const clip = this.clips.get(id);
    if (!clip) throw invalid('音频引用已失效或不可用。');
    const length = 4 * Math.ceil(clip.bytes.length / 3);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= length || offset % 4) {
      throw invalid('音频 Base64 偏移无效。');
    }
    const start = offset / 4 * 3;
    const end = Math.min(start + AUDIO_CHARS / 4 * 3, clip.bytes.length);
    return {base64: clip.bytes.toString('base64', start, end), mimeType: 'audio/wav', done: end === clip.bytes.length};
  }

  clearRoom(roomKey) {
    for (const [id, clip] of this.clips) {
      if (clip.roomKey === roomKey) this.remove(id);
    }
  }

  close() {
    clearInterval(this.expiry);
    this.clips.clear();
    this.totalBytes = 0;
  }
}

module.exports = {InboundAudio, VOICE_BYTES, VIDEO_FORMATS, decodeVoice, extractPcm, wrapWav};
