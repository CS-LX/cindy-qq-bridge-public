const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function convert() {
  const candidates = [
    path.join(os.homedir(), 'qq-bot', 'llbot-win', 'bin', 'llbot', 'data', 'plugins', '@luckylillia-dev', 'plugin-ffmpeg'),
    path.join(os.homedir(), 'qq-bot', 'llbot', 'bin', 'llbot', 'data', 'plugins', '@luckylillia-dev', 'plugin-ffmpeg')
  ];
  const pluginRoot = candidates.find(dir => fs.existsSync(path.join(dir, 'native', 'loader.cjs')));
  if (!pluginRoot) throw Error('未找到 LLBot 的 @luckylillia-dev/plugin-ffmpeg 扩展。');
  const native = path.join(pluginRoot, 'native');
  const {resolveNativeRoot} = require(path.join(native, 'platform.cjs'));
  const {loadNative} = require(path.join(native, 'loader.cjs'));
  const addon = loadNative(resolveNativeRoot(pluginRoot, native));
  if (!addon.silkVersion()) throw Error('原生平台包缺少 SILK 编码器。');

  const [input, output] = process.argv.slice(2);
  if (!input) return {ok: true};
  await addon.transcodeAudio(input, output, {format: 'silk'});
  const {format, duration} = await addon.probe(output);
  return {ok: true, format, duration};
}

convert().catch(error => ({ok: false, message: error.message})).then(result => {
  process.stdout.write(JSON.stringify(result) + '\n');
});
