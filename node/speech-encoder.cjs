const {execFile} = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {promisify} = require('node:util');
const silkWasm = require('./vendor/silk-wasm.cjs');

const execFileAsync = promisify(execFile);
const MAX_SILK_BYTES = 8 * 1024 * 1024;
const MAX_PCM_BYTES = 32 * 1024 * 1024;

function definite(message) {
  return Object.assign(new Error(message), {definite: true});
}

function hasSilkHeader(content) {
  if (!content || content.length < 9) return false;
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
  const offset = buf[0] === 2 ? 1 : 0;
  return buf.length >= offset + 9 && buf.toString('ascii', offset, offset + 9) === '#!SILK_V3';
}

function isWav(content) {
  if (!content || content.length < 12) return false;
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
  return buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE';
}

function isMp3(content) {
  if (!content || content.length < 3) return false;
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
  return buf.toString('ascii', 0, 3) === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0);
}

function isAmr(content) {
  if (!content || content.length < 6) return false;
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
  return buf.toString('ascii', 0, 6) === '#!AMR\n' ||
    (buf.length >= 9 && buf.toString('ascii', 0, 9) === '#!AMR-WB\n');
}

function findLlbotFfmpegPlugin() {
  const home = os.homedir();
  const candidates = [
    path.join(home, 'qq-bot', 'llbot-win', 'bin', 'llbot', 'data', 'plugins', '@luckylillia-dev', 'plugin-ffmpeg'),
    path.join(home, 'qq-bot', 'llbot', 'bin', 'llbot', 'data', 'plugins', '@luckylillia-dev', 'plugin-ffmpeg')
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'native', 'loader.cjs'))) return dir;
  }
  return '';
}

function windowsFfmpegCandidates() {
  if (process.platform !== 'win32') return [];
  const list = [];
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  list.push(path.join(localAppData,'QQBridge-dev-tools','ffmpeg-9.0.2-essentials_build','bin','ffmpeg.exe'));
  list.push(path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'));
  const pkgRoot = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
  try {
    for (const entry of fs.readdirSync(pkgRoot, {withFileTypes: true})) {
      if (!entry.isDirectory() || !/ffmpeg/i.test(entry.name)) continue;
      const base = path.join(pkgRoot, entry.name);
      list.push(path.join(base, 'bin', 'ffmpeg.exe'));
      try {
        for (const sub of fs.readdirSync(base, {withFileTypes: true})) {
          if (sub.isDirectory()) list.push(path.join(base, sub.name, 'bin', 'ffmpeg.exe'));
        }
      } catch { /* ignore unreadable subdirs */ }
    }
  } catch { /* ignore missing WinGet packages dir */ }
  list.push('C:\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe');
  return list.filter(candidate => fs.existsSync(candidate));
}

async function probeFfmpeg(bin) {
  try {
    await execFileAsync(bin, ['-version'], {timeout: 4000, maxBuffer: 64 * 1024, windowsHide: true});
    return true;
  } catch {
    return false;
  }
}

let cachedFfmpegBin;

async function findFfmpegBinary({ffmpegBin} = {}) {
  if (ffmpegBin) return (await probeFfmpeg(ffmpegBin)) ? ffmpegBin : '';
  if (cachedFfmpegBin && (cachedFfmpegBin === 'ffmpeg' || fs.existsSync(cachedFfmpegBin))) {
    return cachedFfmpegBin;
  }
  const envBin = String(process.env.FFMPEG_PATH || '').trim();
  const candidates = [
    ...(envBin && fs.existsSync(envBin) ? [envBin] : []),
    'ffmpeg',
    ...windowsFfmpegCandidates()
  ];
  for (const candidate of candidates) {
    if (await probeFfmpeg(candidate)) {
      cachedFfmpegBin = candidate;
      return candidate;
    }
  }
  return '';
}

async function runLlbotSpeechPlugin(inputPath, outputPath) {
  const home = os.homedir();
  const llbotNode = process.platform === 'win32'
    ? process.execPath
    : [path.join(home, 'qq-bot', 'llbot', 'bin', 'llbot', 'node'), process.execPath].find(bin => fs.existsSync(bin)) || process.execPath;
  const args = inputPath ? [path.join(__dirname, 'speech.cjs'), inputPath, outputPath] : [path.join(__dirname, 'speech.cjs')];
  const {stdout} = await execFileAsync(llbotNode, args, {
    timeout: inputPath ? 20_000 : 8000,
    maxBuffer: 64 * 1024,
    windowsHide: true
  });
  return JSON.parse(stdout);
}

async function checkSpeechEncoder(options = {}) {
  const ffmpeg = await findFfmpegBinary(options);
  if (ffmpeg) return {ok: true, engine: 'silk-wasm+ffmpeg', ffmpegBin: ffmpeg};
  if (findLlbotFfmpegPlugin()) {
    try {
      const result = await runLlbotSpeechPlugin();
      if (result?.ok) return {ok: true, engine: 'llbot-plugin-ffmpeg'};
    } catch { /* fall through to error */ }
  }
  throw definite('语音转码需要本机 ffmpeg 或 LLBot 的 @luckylillia-dev/plugin-ffmpeg 扩展。');
}

async function decodeToPcmWithFfmpeg(ffmpeg, bytes, ext) {
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'cindy-qq-speech-'));
  try {
    const suffix = ext && /^\.[a-z0-9]{1,8}$/i.test(ext) ? ext : (isWav(bytes) ? '.wav' : isAmr(bytes) ? '.amr' : '.mp3');
    const input = path.join(temp, 'input' + suffix);
    await fsp.writeFile(input, bytes, {mode: 0o600});
    const {stdout} = await execFileAsync(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-i', input,
      '-f', 's16le', '-ar', '24000', '-ac', '1', 'pipe:1'
    ], {
      encoding: 'buffer',
      maxBuffer: MAX_PCM_BYTES,
      timeout: 25_000,
      windowsHide: true
    });
    if (!stdout || !stdout.length) throw definite('ffmpeg 解码音频结果为空。');
    return stdout;
  } catch (error) {
    if (error.definite) throw error;
    const reason = String(error.message || error.code || '未知错误')
      .replaceAll(temp, '<临时目录>').replace(/[\r\n\u2028\u2029]+/g, ' ').slice(0, 150);
    throw definite('音频解码失败（' + reason + '）。');
  } finally {
    await fsp.rm(temp, {recursive: true, force: true});
  }
}

async function encodeToSilk(input, {ext = '', ffmpegBin} = {}) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input || []);
  if (!bytes.length || bytes.length > MAX_SILK_BYTES) {
    throw definite('语音音频为空或超过 8 MiB。');
  }
  if (hasSilkHeader(bytes)) {
    const ms = silkWasm.getDuration(bytes);
    return {silk: bytes, duration: Math.max(1, Math.round(ms / 1000))};
  }
  if (isWav(bytes)) {
    try {
      const encoded = await silkWasm.encode(bytes, 0);
      const silk = Buffer.from(encoded.data);
      if (hasSilkHeader(silk) && silk.length <= MAX_SILK_BYTES) {
        return {silk, duration: Math.max(1, Math.round(encoded.duration / 1000))};
      }
    } catch { /* Fall through to ffmpeg for non-standard WAV sample rates. */ }
  }
  const normalizedExt = String(ext || '').toLowerCase();
  if (!isMp3(bytes) && !isWav(bytes) && !isAmr(bytes) && !['.mp3', '.wav', '.amr'].includes(normalizedExt)) {
    throw definite('音频格式不受支持，须为 SILK、MP3、WAV 或 AMR。');
  }

  const ffmpeg = await findFfmpegBinary({ffmpegBin});
  if (ffmpeg) {
    const pcm = await decodeToPcmWithFfmpeg(ffmpeg, bytes, normalizedExt);
    let encoded;
    try {
      encoded = await silkWasm.encode(pcm, 24000);
    } catch (error) {
      throw definite('SILK 编码失败（' + String(error.message || '未知错误').slice(0, 120) + '）。');
    }
    const silk = Buffer.from(encoded.data);
    if (!hasSilkHeader(silk) || !silk.length || silk.length > MAX_SILK_BYTES) {
      throw definite('SILK 转码结果无效或超过 8 MiB。');
    }
    return {silk, duration: Math.max(1, Math.round(encoded.duration / 1000))};
  }

  if (findLlbotFfmpegPlugin()) {
    const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'cindy-qq-speech-'));
    try {
      const suffix = normalizedExt || (isWav(bytes) ? '.wav' : isAmr(bytes) ? '.amr' : '.mp3');
      const inputPath = path.join(temp, 'input' + suffix);
      const outputPath = path.join(temp, 'output.silk');
      await fsp.writeFile(inputPath, bytes, {mode: 0o600});
      const result = await runLlbotSpeechPlugin(inputPath, outputPath);
      if (!result?.ok) throw definite(result?.message || 'LLBot FFmpeg/SILK 转码失败。');
      const silk = await fsp.readFile(outputPath);
      if (!hasSilkHeader(silk) || !silk.length || silk.length > MAX_SILK_BYTES) {
        throw definite('SILK 转码结果无效或超过 8 MiB。');
      }
      return {silk, duration: Math.max(1, Math.round(Number(result.duration) || 1))};
    } finally {
      await fsp.rm(temp, {recursive: true, force: true});
    }
  }

  throw definite('语音转码失败：未找到本机 ffmpeg 或 LLBot 的 @luckylillia-dev/plugin-ffmpeg 扩展。');
}

module.exports = {
  checkSpeechEncoder,
  encodeToSilk,
  findFfmpegBinary,
  findLlbotFfmpegPlugin,
  hasSilkHeader,
  isAmr,
  isMp3,
  isWav
};
