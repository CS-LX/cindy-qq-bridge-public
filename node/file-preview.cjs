const {inflateRawSync} = require('node:zlib');

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_DOCUMENT_XML = 256 * 1024;

function zipDirectory(bytes) {
  for (let end = bytes.length - 22; end >= Math.max(0, bytes.length - 65_557); end--) {
    if (bytes.readUInt32LE(end) !== EOCD || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length) continue;
    const count = bytes.readUInt16LE(end + 10);
    const offset = bytes.readUInt32LE(end + 16);
    if (bytes.readUInt32LE(end + 4) || bytes.readUInt16LE(end + 8) !== count || count > 4096 ||
      offset + bytes.readUInt32LE(end + 12) !== end) return null;
    let cursor = offset;
    const entries = [];
    for (let index = 0; index < count; index++) {
      if (cursor + 46 > end || bytes.readUInt32LE(cursor) !== CENTRAL) return null;
      const nameEnd = cursor + 46 + bytes.readUInt16LE(cursor + 28);
      const next = nameEnd + bytes.readUInt16LE(cursor + 30) + bytes.readUInt16LE(cursor + 32);
      if (next > end || bytes.readUInt16LE(cursor + 34)) return null;
      entries.push({name: bytes.toString('utf8', cursor + 46, nameEnd), flags: bytes.readUInt16LE(cursor + 8),
        method: bytes.readUInt16LE(cursor + 10), compressed: bytes.readUInt32LE(cursor + 20),
        size: bytes.readUInt32LE(cursor + 24), offset: bytes.readUInt32LE(cursor + 42)});
      cursor = next;
    }
    return cursor === end ? entries : null;
  }
  return null;
}

function docxText(bytes) {
  const document = 'word/document.xml';
  const matches = zipDirectory(bytes)?.filter(entry => entry.name === document);
  if (matches?.length !== 1) return '';
  const {offset, compressed, size, flags, method} = matches[0];
  if (size === 0 || size > MAX_DOCUMENT_XML || compressed > MAX_DOCUMENT_XML || flags & 1 ||
      offset + 30 > bytes.length || bytes.readUInt32LE(offset) !== LOCAL ||
      bytes.readUInt16LE(offset + 6) !== flags || bytes.readUInt16LE(offset + 8) !== method) return '';
  const nameEnd = offset + 30 + bytes.readUInt16LE(offset + 26);
  if (bytes.toString('utf8', offset + 30, nameEnd) !== document) return '';
  const start = nameEnd + bytes.readUInt16LE(offset + 28);
  if (start + compressed > bytes.length) return '';
  const data = bytes.subarray(start, start + compressed);
  const xml = method === 0 ? data : method === 8 ? inflateRawSync(data, {maxOutputLength: MAX_DOCUMENT_XML}) : null;
  if (xml?.length !== size) return '';
  const content = new TextDecoder('utf-8', {fatal: true}).decode(xml);
  if (/<!DOCTYPE|<!ENTITY/iu.test(content) || !/<w:document\b[^>]*\bxmlns:w=["']http:\/\/schemas\.openxmlformats\.org\/wordprocessingml\/2006\/main["']/u.test(content)) return '';
  const entities = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"};
  const paragraphs = [];
  for (const paragraph of content.matchAll(/<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/gu)) {
    const runs = [...paragraph[1].matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/gu)];
    const text = runs.map(run => run[1].replace(/&(amp|lt|gt|quot|apos);/gu, (_, key) => entities[key])).join('');
    if (text.trim()) paragraphs.push(text);
  }
  return paragraphs.join('\n');
}

function packagePreview(bytes, ext) {
  if (ext === '.pdf') {
    const version = /^%PDF-(\d\.\d)(?:\r|\n)/u.exec(bytes.toString('latin1', 0, 16))?.[1];
    return version ? {kind: 'pdf-info', text: 'PDF ' + version, pdfVersion: version, reason: 'pdf_metadata_only'} :
      {kind: 'unavailable', text: '', reason: 'invalid_pdf'};
  }
  if (ext === '.docx') {
    const text = docxText(bytes);
    return text ? {kind: 'docx-text', text} : {kind: 'unavailable', text: '', reason: 'docx_metadata_only'};
  }
  const dir = zipDirectory(bytes);
  const text = dir ? ['ZIP 共 ' + dir.length + ' 项', ...dir.slice(0, 20)
  .map(entry => entry.name.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 140)),
    ...(dir.length > 20 ? ['…仅显示前 20 项'] : [])].join('\n') : '';
  return {kind: 'zip-list', text};
}

module.exports = {packagePreview};
