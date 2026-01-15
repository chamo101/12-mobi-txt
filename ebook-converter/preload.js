// uTools 预加载脚本 - 电子书转TXT（完整版）
var fs = require('fs');
var path = require('path');
var zlib = require('zlib');
var cp = require('child_process');

var cachedEbookConvertPath = null;
var cachedEbookConvertChecked = false;

var DEBUG = false;
function debugLog() {
  if (!DEBUG) return;
  if (typeof console !== 'undefined' && console && typeof console.log === 'function') {
    console.log.apply(console, arguments);
  }
}

// ============================================
// 轻量级 ZIP 解析器
// ============================================
function LiteZip(buffer) {
  this.buffer = buffer;
  this.files = {};
}

LiteZip.load = function(buffer) {
  var zip = new LiteZip(buffer);
  zip.parse();
  return zip;
};

LiteZip.prototype.parse = function() {
  var buf = this.buffer;
  var centralDirPos = -1;
  for (var i = buf.length - 22; i >= 0; i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      centralDirPos = i;
      break;
    }
  }
  if (centralDirPos === -1) throw new Error('Invalid ZIP');

  var centralDirSize = buf.readUInt32LE(centralDirPos + 12);
  var centralDirOffset = buf.readUInt32LE(centralDirPos + 16);
  var pos = centralDirOffset;

  while (pos < centralDirOffset + centralDirSize) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    var nameLen = buf.readUInt16LE(pos + 28);
    var extraLen = buf.readUInt16LE(pos + 30);
    var commentLen = buf.readUInt16LE(pos + 32);
    var localHeaderOffset = buf.readUInt32LE(pos + 42);
    var compressedSize = buf.readUInt32LE(pos + 20);
    var compressionMethod = buf.readUInt16LE(pos + 10);
    var name = buf.toString('utf8', pos + 46, pos + 46 + nameLen);

    var dataPos = localHeaderOffset + 30;
    dataPos += buf.readUInt16LE(localHeaderOffset + 26);
    dataPos += buf.readUInt16LE(localHeaderOffset + 28);

    this.files[name] = { compressionMethod: compressionMethod, compressedSize: compressedSize, dataPos: dataPos };
    pos += 46 + nameLen + extraLen + commentLen;
  }
};

LiteZip.prototype.file = function(name) {
  var f = this.files[name];
  if (!f) return null;
  var self = this;
  return {
    getContent: function() {
      var buf = self.buffer;
      if (f.compressionMethod === 0) {
        return buf.slice(f.dataPos, f.dataPos + f.compressedSize).toString('utf-8');
      } else if (f.compressionMethod === 8) {
        var compressed = buf.slice(f.dataPos, f.dataPos + f.compressedSize);
        try {
          return zlib.inflateRawSync(compressed).toString('utf-8');
        } catch (e) {
          return zlib.inflateSync(compressed).toString('utf-8');
        }
      }
      return '';
    }
  };
};

LiteZip.prototype.filesArray = function() {
  return Object.keys(this.files);
};

// ============================================
// HTML 转 TXT
// ============================================
function htmlToText(html) {
  var text = html;

  // 移除 script 和 style 标签
  text = text.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');
  text = text.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');

  // 解码 HTML 实体（包括数字实体如 &#20013;）
  text = decodeHtmlEntities(text);

  // 移除所有 HTML 标签
  text = text.replace(/<[^>]+>/g, '');

  // 处理常见 HTML 符号
  text = text.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
             .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
             .replace(/&mdash;/g, '—').replace(/&ndash;/g, '–');

  // 清理每一行
  var lines = text.split(/[\r\n]+/);
  var result = [];
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (line && line.length > 0) {
      // 跳过一些明显不是内容的行
      if (!line.match(/^(ISBN|©|Simplif|http|www\.|E-?mail|电话|销售|版权|开本)/)) {
        if (isLineReadable(line)) result.push(line);
      }
    }
  }
  return result.join('\n');
}

// 解码 HTML 实体（包括数字实体）
function decodeHtmlEntities(str) {
  // 解码数字实体 &#1234; 和 &#x1ab;
  str = str.replace(/&#(\d+);/g, function(match, dec) {
    return String.fromCharCode(dec);
  });
  str = str.replace(/&#x([0-9a-fA-F]+);/g, function(match, hex) {
    return String.fromCharCode(parseInt(hex, 16));
  });

  // 解码常见命名实体
  var entities = {
    'nbsp': ' ', 'lt': '<', 'gt': '>', 'amp': '&', 'quot': '"', 'apos': "'",
    'copy': '©', 'reg': '®', 'trade': '™', 'euro': '€', 'pound': '£',
    'mdash': '—', 'ndash': '–', 'hellip': '...', 'laquo': '«', 'raquo': '»',
    'rsquo': '\u2019', 'lsquo': '\u2018', 'ldquo': '\u201C', 'rdquo': '\u201D'
  };

  for (var key in entities) {
    str = str.replace(new RegExp('&' + key + ';', 'g'), entities[key]);
  }

  return str;
}

function isLineReadable(line) {
  if (!line) return false;

  var validChars = 0;
  var total = line.length;
  for (var j = 0; j < total; j++) {
    var code = line.charCodeAt(j);
    if ((code >= 0x4e00 && code <= 0x9fff) ||
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122) ||
        (code >= 48 && code <= 57) ||
        code === 32 ||
        code === 9 ||
        (code >= 0x3000 && code <= 0x303f) ||
        (code >= 0xff00 && code <= 0xffef) ||
        (code >= 33 && code <= 126)) {
      validChars++;
    }
  }

  if (total < 6) return validChars === total;
  return validChars >= total * 0.6;
}

function evaluateTextQuality(text) {
  var sample = (text || '').slice(0, 20000);
  var total = 0;
  var good = 0;
  var bad = 0;
  var cjk = 0;
  var asciiLetters = 0;
  var replacement = 0;

  for (var i = 0; i < sample.length; i++) {
    var code = sample.charCodeAt(i);
    if (code === 0xFFFD) replacement++;
    if (code === 10 || code === 13 || code === 9) continue;

    total++;
    if (code < 32) {
      bad++;
      continue;
    }
    if (code >= 0x4e00 && code <= 0x9fff) {
      cjk++;
      good++;
      continue;
    }
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      asciiLetters++;
      good++;
      continue;
    }
    if ((code >= 48 && code <= 57) || code === 32) {
      good++;
      continue;
    }
    if ((code >= 33 && code <= 126) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef)) {
      good++;
      continue;
    }

    bad++;
  }

  if (total < 200) return { ok: true };

  var goodRatio = good / total;
  var badRatio = bad / total;

  if (replacement > total * 0.05) return { ok: false, reason: '包含过多替换字符' };
  if (goodRatio < 0.55 || badRatio > 0.25) return { ok: false, reason: '可读字符比例过低' };
  if (cjk < 10 && asciiLetters < 80) return { ok: false, reason: '缺少可读文本特征' };

  return { ok: true };
}

function tryFindEbookConvert() {
  if (cachedEbookConvertChecked) return cachedEbookConvertPath;
  cachedEbookConvertChecked = true;

  var candidates = [];
  if (typeof process !== 'undefined' && process.env && process.env.CALIBRE_EBOOK_CONVERT) {
    candidates.push(process.env.CALIBRE_EBOOK_CONVERT);
  }

  if (typeof process !== 'undefined' && process.platform === 'win32') {
    candidates.push('C:\\\\Program Files\\\\Calibre2\\\\ebook-convert.exe');
    candidates.push('C:\\\\Program Files (x86)\\\\Calibre2\\\\ebook-convert.exe');
    candidates.push('C:\\\\Program Files\\\\Calibre\\\\ebook-convert.exe');
    candidates.push('C:\\\\Program Files (x86)\\\\Calibre\\\\ebook-convert.exe');
  } else if (typeof process !== 'undefined' && process.platform === 'darwin') {
    candidates.push('/Applications/calibre.app/Contents/MacOS/ebook-convert');
  } else {
    candidates.push('/usr/bin/ebook-convert');
    candidates.push('/usr/local/bin/ebook-convert');
  }

  for (var i = 0; i < candidates.length; i++) {
    try {
      if (candidates[i] && fs.existsSync(candidates[i])) {
        cachedEbookConvertPath = candidates[i];
        return cachedEbookConvertPath;
      }
    } catch (e) {}
  }

  try {
    var res = cp.spawnSync('ebook-convert', ['--version'], { encoding: 'utf8', windowsHide: true });
    if (res && res.status === 0) {
      cachedEbookConvertPath = 'ebook-convert';
      return cachedEbookConvertPath;
    }
  } catch (e) {}

  cachedEbookConvertPath = null;
  return null;
}

function convertWithEbookConvert(inputPath, outputPath) {
  var exe = tryFindEbookConvert();
  if (!exe) return { success: false, error: '未检测到 ebook-convert（可选外部转换器）' };

  var args = [inputPath, outputPath, '--txt-output-formatting', 'plain'];
  var res;
  try {
    res = cp.spawnSync(exe, args, { encoding: 'utf8', windowsHide: true });
  } catch (e) {
    return { success: false, error: '调用 ebook-convert 失败: ' + e.message };
  }

  if (!res || res.status !== 0) {
    var errText = (res && (res.stderr || res.stdout)) ? String(res.stderr || res.stdout) : '';
    errText = errText.trim();
    return { success: false, error: 'ebook-convert 转换失败' + (errText ? (': ' + errText.slice(0, 500)) : '') };
  }

  if (!fs.existsSync(outputPath)) return { success: false, error: 'ebook-convert 未生成输出文件' };
  return { success: true, outputPath: outputPath };
}

// ============================================
// EPUB 转 TXT
// ============================================
function convertEpub(epubPath) {
  try {
    var data = fs.readFileSync(epubPath);
    var zip = LiteZip.load(data);
    var fullText = '';
    var htmlFiles = zip.filesArray().filter(function(f) { return f.match(/\.(html|xhtml)$/i); }).sort();

    for (var i = 0; i < htmlFiles.length; i++) {
      var entry = zip.file(htmlFiles[i]);
      if (entry) {
        var content = entry.getContent();
        var text = htmlToText(content);
        if (text.length > 20) fullText += text + '\n\n';
      }
    }

    fullText = fullText.split('\n').filter(function(l) { return l.trim(); }).join('\n');
    var outputPath = epubPath.replace(/\.epub$/i, '.txt');
    fs.writeFileSync(outputPath, fullText, 'utf-8');
    return { success: true, outputPath: outputPath, charCount: fullText.length };
  } catch (e) {
    return { success: false, error: 'EPUB 解析失败: ' + e.message };
  }
}

// ============================================
// MOBI 结构常量 (基于 foliate-js)
// ============================================
var PDB_HEADER = {
  name: [0, 32],
  type: [60, 4],
  creator: [64, 4],
  numRecords: [76, 2]
};

var PALMDOC_HEADER = {
  compression: [0, 2],
  numTextRecords: [8, 2],
  recordSize: [10, 2]
};

var MOBI_HEADER = {
  magic: [16, 4],
  length: [20, 4],
  type: [24, 4],
  encoding: [28, 4],
  uid: [32, 4],
  version: [36, 4],
  titleOffset: [84, 4],
  titleLength: [88, 4],
  exthFlag: [128, 4],
  resourceStart: [108, 4]
};

var MOBI_ENCODING = {
  1252: 'windows-1252',
  65001: 'utf-8'
};

// ============================================
// MOBI 解析工具函数
// ============================================

// 读取结构体
function getStruct(def, buffer) {
  var result = {};
  for (var key in def) {
    var item = def[key];
    var start = item[0];
    var len = item[1];
    var type = item[2] || 'uint';

    if (type === 'string') {
      result[key] = buffer.toString('utf8', start, start + len).replace(/\0.*$/, '');
    } else if (type === 'uint') {
      if (len === 4) {
        result[key] = buffer.readUInt32BE(start);
      } else if (len === 2) {
        result[key] = buffer.readUInt16BE(start);
      } else {
        result[key] = buffer.readUInt8(start);
      }
    }
  }
  return result;
}

// PalmDOC 解压缩算法 (来自 foliate-js)
function decompressPalmDOC(array) {
  var output = [];
  for (var i = 0; i < array.length; i++) {
    var byte = array[i];
    if (byte === 0) {
      output.push(0);
    } else if (byte <= 8) {
      // 复制接下来 1-8 字节
      for (var x = 1; x <= byte; x++) {
        if (i + x < array.length) {
          output.push(array[i + x]);
        }
      }
      i += byte;
    } else if (byte <= 0x7F) {
      // 不压缩的字节
      output.push(byte);
    } else if (byte <= 0xBF) {
      // 长度-距离对
      var nextByte = array[i + 1] || 0;
      var bytes = (byte << 8) | nextByte;
      var distance = (bytes & 0x3FFF) >>> 3;
      var length = (bytes & 0x07) + 3;
      for (var j = 0; j < length; j++) {
        if (output.length >= distance) {
          output.push(output[output.length - distance]);
        }
      }
      i++;
    } else {
      // 空格+字符压缩
      output.push(32);
      output.push(byte ^ 0x80);
    }
  }
  return new Uint8Array(output);
}

// Uint8Array 连接
function concatTypedArray(a, b) {
  var result = new Uint8Array(a.length + b.length);
  result.set(a);
  result.set(b, a.length);
  return result;
}

// ============================================
// 智能文本定位和提取 - 使用中文特征
// ============================================

// 使用中文特征定位文本区域
function findChineseTextRegion(buffer) {
  var maxScore = 0;
  var bestPos = 78; // 默认从 PDB 数据区开始
  var bestEnd = Math.min(buffer.length, 78 + 500000);
  var bestEncoding = 'utf-8';

  // 扫描文件寻找高密度中文区域
  // 增加更多起始位置，特别是针对 UTF-16BE 编码
  var searchPositions = [78, 200, 500, 1000, 2000, 5000, 10000, 20000];

  for (var s = 0; s < searchPositions.length; s++) {
    var pos = searchPositions[s];
    if (pos >= buffer.length - 1000) break;

    // 测试多种编码的中文密度
    var utf8Score = scoreChineseContentUTF8(buffer, pos, Math.min(pos + 10000, buffer.length));
    var utf16leScore = scoreChineseContentUTF16LE(buffer, pos, Math.min(pos + 10000, buffer.length));
    var utf16beScore = scoreChineseContentUTF16BE(buffer, pos, Math.min(pos + 10000, buffer.length));

    var maxLocalScore = Math.max(utf8Score, utf16leScore, utf16beScore);
    var localEncoding = 'utf-8';
    if (utf16leScore > maxLocalScore) localEncoding = 'utf16le';
    if (utf16beScore > maxLocalScore) localEncoding = 'utf16be';

    debugLog('位置', pos, ': UTF-8=' + utf8Score + ', UTF-16LE=' + utf16leScore + ', UTF-16BE=' + utf16beScore);

    if (maxLocalScore > maxScore) {
      maxScore = maxLocalScore;
      bestPos = pos;
      bestEncoding = localEncoding;
      // 动态确定结束位置 - 继续扫描直到中文密度骤降
      var endScan = pos + 50000;
      var lastHighScorePos = pos + 10000;
      var currentDensity = maxLocalScore;

      for (var check = pos + 10000; check < Math.min(endScan, buffer.length - 1000); check += 5000) {
        var newScore = Math.max(
          scoreChineseContentUTF8(buffer, check, Math.min(check + 5000, buffer.length)),
          scoreChineseContentUTF16LE(buffer, check, Math.min(check + 5000, buffer.length)),
          scoreChineseContentUTF16BE(buffer, check, Math.min(check + 5000, buffer.length))
        );
        // 如果密度降到之前的 20% 以下，认为文本结束
        if (newScore < currentDensity * 0.2 && newScore < 50) {
          break;
        }
        if (newScore > 30) {
          lastHighScorePos = check + 5000;
          currentDensity = newScore;
        }
      }
      bestEnd = Math.min(lastHighScorePos, buffer.length);
    }
  }

  debugLog('最佳文本区域: 起始=' + bestPos + ', 结束=' + bestEnd + ', 编码=' + bestEncoding + ', 得分=' + maxScore);
  return { start: bestPos, end: bestEnd, score: maxScore, encoding: bestEncoding };
}

// 评分 UTF-16BE 区域的中文内容密度
function scoreChineseContentUTF16BE(buffer, start, end) {
  var chineseCount = 0;
  var asciiCount = 0;
  var htmlTagCount = 0;
  var checkLen = Math.min(end - start, 5000);

  // UTF-16BE: 中文高位在前，如 "中" = 0x4E 0x2D
  for (var i = start; i < start + checkLen - 1; i += 2) {
    var high = buffer[i];
    var low = buffer[i + 1];

    // 检查中文字符 (0x4E00-0x9FFF 在 BE 中是 4E XX 到 9F XX)
    if ((high === 0x4E || (high >= 0x4F && high <= 0x9F)) && low >= 0x00 && low <= 0xFF) {
      chineseCount++;
      continue;
    }

    // 检查 ASCII 字符
    if (high === 0x00 && ((low >= 65 && low <= 90) || (low >= 97 && low <= 122))) {
      asciiCount++;
    }

    // 检查 HTML 标签 '<' = 0x00 0x3C
    if (high === 0x00 && low === 0x3C && i < start + checkLen - 3) {
      var high2 = buffer[i + 2];
      var low2 = buffer[i + 3];
      if (high2 === 0x00 && ((low2 >= 65 && low2 <= 90) || (low2 >= 97 && low2 <= 122) || low2 === 47)) {
        htmlTagCount++;
      }
    }
  }

  return chineseCount * 100 + htmlTagCount * 5 + asciiCount;
}

// 评分 UTF-8 区域的中文内容密度
function scoreChineseContentUTF8(buffer, start, end) {
  var chineseCount = 0;
  var asciiCount = 0;
  var htmlTagCount = 0;
  var checkLen = Math.min(end - start, 5000);

  for (var i = start; i < start + checkLen - 2; i++) {
    var b1 = buffer[i];
    var b2 = buffer[i + 1];

    // 检查 UTF-8 中文 (E4-E9 开头的三字节序列)
    if (b1 >= 0xE4 && b1 <= 0xE9 && b2 >= 0x80 && b2 <= 0xBF) {
      var b3 = buffer[i + 2];
      if (b3 >= 0x80 && b3 <= 0xBF) {
        chineseCount++;
        i += 2; // 跳过已检查的字节
        continue;
      }
    }

    // 检查 ASCII 字母（英文内容）
    if ((b1 >= 65 && b1 <= 90) || (b1 >= 97 && b1 <= 122)) {
      asciiCount++;
    }

    // 检查 HTML 标签
    if (b1 === 60 && i < start + checkLen - 1) { // '<'
      var next = buffer[i + 1];
      if ((next >= 65 && next <= 90) || (next >= 97 && next <= 122) || next === 47) {
        htmlTagCount++;
      }
    }
  }

  // 计算得分：中文字符权重最高，HTML 标签次之，ASCII 再次
  return chineseCount * 100 + htmlTagCount * 5 + asciiCount;
}

// 评分 UTF-16LE 区域的中文内容密度
function scoreChineseContentUTF16LE(buffer, start, end) {
  var chineseCount = 0;
  var asciiCount = 0;
  var htmlTagCount = 0;
  var checkLen = Math.min(end - start, 5000);

  // UTF-16LE: 中文低位在前，如 "中" = 0x2D 0x4E
  for (var i = start; i < start + checkLen - 1; i += 2) {
    var low = buffer[i];
    var high = buffer[i + 1];

    // 检查中文字符 (0x4E00-0x9FFF 在 LE 中是 XX 4E 到 XX 9F)
    if (high === 0x4E || (high >= 0x50 && high <= 0x9F)) {
      if (low >= 0x00 && low <= 0xFF) {
        chineseCount++;
        continue;
      }
    }

    // 检查 ASCII 字符
    if (high === 0x00 && ((low >= 65 && low <= 90) || (low >= 97 && low <= 122))) {
      asciiCount++;
    }

    // 检查 HTML 标签 '<' = 0x3C 0x00
    if (low === 0x3C && high === 0x00 && i < start + checkLen - 3) {
      var nextLow = buffer[i + 2];
      if ((nextLow >= 65 && nextLow <= 90) || (nextLow >= 97 && nextLow <= 122) || nextLow === 47) {
        htmlTagCount++;
      }
    }
  }

  return chineseCount * 100 + htmlTagCount * 5 + asciiCount;
}

// 尝试从指定区域提取最佳编码的文本
function extractBestTextFromRegion(buffer, start, end) {
  var candidates = [];

  // 尝试 UTF-8
  try {
    var utf8Text = buffer.toString('utf-8', start, end);
    var utf8Score = scoreExtractedText(utf8Text);
    candidates.push({ encoding: 'utf-8', text: utf8Text, score: utf8Score });
    console.log('UTF-8 解码得分:', utf8Score);
  } catch (e) {}

  // 尝试 UTF-16LE (UCS-2)
  try {
    var utf16leText = buffer.toString('utf16le', start, end);
    var utf16leScore = scoreExtractedText(utf16leText);
    candidates.push({ encoding: 'utf16le', text: utf16leText, score: utf16leScore });
    console.log('UTF-16LE 解码得分:', utf16leScore);
  } catch (e) {}

  // 尝试 UTF-16BE
  try {
    var utf16beText = decodeUTF16BE(buffer, start, end);
    var utf16beScore = scoreExtractedText(utf16beText);
    candidates.push({ encoding: 'utf16be', text: utf16beText, score: utf16beScore });
    console.log('UTF-16BE 解码得分:', utf16beScore);
  } catch (e) {}

  // 尝试 GBK/GB2312 (通过 Latin1 然后转换)
  try {
    var latinText = buffer.toString('latin1', start, end);
    var latinScore = scoreExtractedText(latinText);
    candidates.push({ encoding: 'latin1', text: latinText, score: latinScore });
    console.log('Latin1 解码得分:', latinScore);
  } catch (e) {}

  // 选择得分最高的
  candidates.sort(function(a, b) { return b.score - a.score; });
  return candidates.length > 0 ? candidates[0] : null;
}

// 对提取的文本进行评分
function scoreExtractedText(text) {
  var chineseChars = 0;
  var asciiChars = 0;
  var chinesePunctuation = 0;
  var validChars = 0;
  var garbageChars = 0;
  var hasHtmlTags = false;

  var checkLen = Math.min(text.length, 5000);

  for (var i = 0; i < checkLen; i++) {
    var code = text.charCodeAt(i);

    // 中文字符
    if (code >= 0x4E00 && code <= 0x9FFF) {
      chineseChars++;
      validChars++;
    }
    // 中文标点
    else if (code >= 0x3000 && code <= 0x303F) {
      chinesePunctuation++;
      validChars++;
    }
    // 全角字符
    else if (code >= 0xFF00 && code <= 0xFFEF) {
      validChars++;
    }
    // ASCII 字母
    else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      asciiChars++;
      validChars++;
    }
    // 数字和空格
    else if ((code >= 48 && code <= 57) || code === 32 || code === 10 || code === 13) {
      validChars++;
    }
    // 控制字符（排除换行和制表符）
    else if (code < 32 && code !== 9 && code !== 10 && code !== 13) {
      garbageChars++;
    }

    // 检测 HTML 标签
    if (i < checkLen - 1 && text[i] === '<') {
      var next = text[i + 1].toLowerCase();
      if (next >= 'a' && next <= 'z' || next === '/') {
        hasHtmlTags = true;
      }
    }
  }

  // 计算得分
  // 中文权重最高，因为有中文字符说明编码正确
  var score = chineseChars * 1000 + chinesePunctuation * 500 + asciiChars * 10 + validChars;

  // 如果有 HTML 标签，加分
  if (hasHtmlTags) score += 1000;

  // 如果乱码字符过多，大幅扣分
  if (garbageChars > checkLen * 0.1) {
    score -= 50000;
  }

  // 如果几乎没有中文字符和有效内容，扣分
  if (chineseChars < 10 && validChars < checkLen * 0.3) {
    score -= 10000;
  }

  return Math.max(0, score);
}

// ============================================
// 加载 foliate-js 解析器
// ============================================
var parseMobiFile = null;
try {
  var mobiFoliate = require('./mobi-foliate.js');
  if (mobiFoliate && typeof mobiFoliate.parseMobiFile === 'function') {
    parseMobiFile = mobiFoliate.parseMobiFile;
    debugLog('foliate-js 解析器已加载');
  }
} catch (e) {
  debugLog('foliate-js 解析器加载失败:', e && e.message ? e.message : e);
}

// ============================================
// MOBI 转 TXT (使用 foliate-js 解析器)
// ============================================
function convertMobi(mobiPath) {
  try {
    debugLog('=== 开始 MOBI 转换 ===');
    debugLog('文件路径:', mobiPath);

    var outputPathPreferred = mobiPath.replace(/\.(mobi|azw|azw3)$/i, '.txt');

    var buffer = fs.readFileSync(mobiPath);
    debugLog('文件大小:', buffer.length, 'bytes');

    // 1. 尝试按 ZIP/KF8（常见 AZW3）解析 HTML
    var zipText = tryParseAsZip(buffer);
    if (zipText && zipText.length > 500) {
      debugLog('作为 ZIP/KF8 格式解析成功，文本长度:', zipText.length);
      var zipQuality = evaluateTextQuality(zipText);
      if (zipQuality.ok) return saveMobiText(mobiPath, zipText);
    }

    // 2. 优先使用 foliate-js 解析器（兼容大部分 MOBI/AZW/AZW3）
    if (parseMobiFile) {
      debugLog('使用 foliate-js 解析器...');
      try {
        var result = parseMobiFile(buffer);
        debugLog('foliate-js 解析成功，元数据:', result && result.metadata);

        if (result && result.text && result.text.length >= 50) {
          var cleanText = cleanMobiHtmlText(result.text);
          var foliateQuality = evaluateTextQuality(cleanText);
          if (foliateQuality.ok) return saveMobiText(mobiPath, cleanText);
        }
      } catch (foliateErr) {
        debugLog('foliate-js 解析失败:', foliateErr && foliateErr.message ? foliateErr.message : foliateErr);
      }
    }

    // 3. 备用：使用标准 MOBI 解析流程
    try {
      debugLog('尝试标准 MOBI 解析流程...');
      var stdText = parseStandardMobi(buffer);
      if (stdText && stdText.trim().length >= 50) {
        var stdQuality = evaluateTextQuality(stdText);
        if (stdQuality.ok) return saveMobiText(mobiPath, stdText);
      }
    } catch (stdErr) {
      debugLog('标准 MOBI 解析失败:', stdErr && stdErr.message ? stdErr.message : stdErr);
    }

    // 4. 最后兜底：使用智能中文区域定位 + 编码检测
    debugLog('使用备用智能文本定位方法...');
    var region = findChineseTextRegion(buffer);

    if (!region || region.score < 100) {
      debugLog('未找到有效的中文文本区域');
      var outputPathEarly = mobiPath.replace(/\.(mobi|azw|azw3)$/i, '.txt');
      var calibreEarly = convertWithEbookConvert(mobiPath, outputPathEarly);
      if (calibreEarly && calibreEarly.success) return { success: true, outputPath: outputPathEarly, charCount: 0 };
      return { success: false, error: '无法从文件中提取文本（可能使用 DRM 或格式不支持）' + (calibreEarly && calibreEarly.error ? ('，且外部转换失败: ' + calibreEarly.error) : '') };
    }

    debugLog('验证三种编码，选择中文最多的...');

    var utf8Text = buffer.toString('utf-8', region.start, region.end);
    var utf16leText = buffer.toString('utf16le', region.start, region.end);
    var utf16beText = decodeUTF16BE(buffer, region.start, region.end);

    var utf8Chinese = (utf8Text.match(/[\u4e00-\u9fff]/g) || []).length;
    var utf16leChinese = (utf16leText.match(/[\u4e00-\u9fff]/g) || []).length;
    var utf16beChinese = (utf16beText.match(/[\u4e00-\u9fff]/g) || []).length;

    debugLog('UTF-8 中文数:', utf8Chinese, 'UTF-16LE 中文数:', utf16leChinese, 'UTF-16BE 中文数:', utf16beChinese);

    var text = utf16leText;
    var usedEncoding = 'utf16le';

    if (utf16beChinese > utf16leChinese && utf16beChinese > utf8Chinese) {
      text = utf16beText;
      usedEncoding = 'utf16be';
    } else if (utf8Chinese > utf16leChinese && utf8Chinese > utf16beChinese) {
      text = utf8Text;
      usedEncoding = 'utf-8';
    }

    if (!text || text.trim().length < 50) {
      return { success: false, error: '无法从 MOBI 文件中提取有效文本' };
    }

    var finalText = cleanMobiHtmlText(text);
    var finalQuality = evaluateTextQuality(finalText);
    if (finalQuality.ok) {
      debugLog('最终使用编码:', usedEncoding, '清理后文本长度:', finalText.length);
      return saveMobiText(mobiPath, finalText);
    }

    var outputPath = mobiPath.replace(/\.(mobi|azw|azw3)$/i, '.txt');
    var calibreRes = convertWithEbookConvert(mobiPath, outputPath);
    if (calibreRes && calibreRes.success) return { success: true, outputPath: outputPath, charCount: 0 };

    return { success: false, error: '提取结果疑似乱码（可能是 DRM 或 Huff/CDIC），且外部转换失败: ' + (calibreRes && calibreRes.error ? calibreRes.error : '未知错误') };
  } catch (e) {
    console.error('MOBI 转换异常:', e);
    return { success: false, error: 'MOBI 解析失败: ' + e.message };
  }
}

// 尝试作为 ZIP/KF8 解析
function tryParseAsZip(buffer) {
  try {
    var zip = LiteZip.load(buffer);
    var htmlFiles = zip.filesArray().filter(function(f) {
      return f.match(/\.(html|htm|xhtml)$/i) && !f.match(/toc|index|cover/i);
    });

    if (htmlFiles.length > 0) {
      debugLog('找到 HTML 文件:', htmlFiles.length);
      var fullText = '';
      for (var i = 0; i < htmlFiles.length; i++) {
        var entry = zip.file(htmlFiles[i]);
        if (entry) {
          var content = entry.getContent();
          var textFromHtml = htmlToText(content);
          if (textFromHtml.length > 50) {
            fullText += textFromHtml + '\n\n';
          }
        }
      }
      return fullText;
    }
  } catch (zipErr) {
    debugLog('不是 ZIP 格式:', zipErr.message);
  }
  return null;
}

// 解析标准 MOBI 格式
function parseStandardMobi(buffer) {
  console.log('解析标准 MOBI 格式...');

  // 检查 PDB 头部
  if (buffer.length < 78) {
    throw new Error('文件太小，不是有效的 MOBI 文件');
  }

  // 读取 PDB 头部
  var pdb = getStruct(PDB_HEADER, buffer);
  console.log('PDB 类型:', pdb.type);
  console.log('记录数量:', pdb.numRecords);

  // 读取记录偏移表
  var offsets = [];
  for (var j = 0; j < pdb.numRecords; j++) {
    var offset = buffer.readUInt32BE(78 + j * 8);
    offsets.push(offset);
  }
  // 添加文件末尾
  offsets.push(buffer.length);
  console.log('记录偏移量数量:', offsets.length);

  // 读取第一个记录（包含头部信息）
  var record0Start = offsets[0];
  var record0End = offsets[1];
  var record0 = buffer.slice(record0Start, record0End);

  // 在记录中查找 MOBI 头部
  var mobiHeaderOffset = -1;
  for (var i = 0; i < record0.length - 4; i++) {
    if (record0[i] === 0x4D && record0[i + 1] === 0x4F &&
        record0[i + 2] === 0x42 && record0[i + 3] === 0x49) {
      mobiHeaderOffset = i;
      break;
    }
  }

  if (mobiHeaderOffset === -1) {
    // 尝试在整个文件开头搜索
    for (var i = 78; i < Math.min(5000, buffer.length - 4); i++) {
      if (buffer[i] === 0x4D && buffer[i + 1] === 0x4F &&
          buffer[i + 2] === 0x42 && buffer[i + 3] === 0x49) {
        mobiHeaderOffset = i;
        record0 = buffer.slice(offsets[0], Math.min(offsets[0] + 2000, buffer.length));
        break;
      }
    }
  }

  if (mobiHeaderOffset === -1) {
    throw new Error('未找到 MOBI 头部标记');
  }

  console.log('MOBI 头部偏移:', mobiHeaderOffset);

  // 读取 PalmDOC 头部（在 MOBI 头部之前）
  var palmdocOffset = mobiHeaderOffset - 16;
  if (palmdocOffset < 0) palmdocOffset = 0;
  var palmdoc = getStruct(PALMDOC_HEADER, buffer.slice(record0Start + palmdocOffset));

  console.log('压缩类型:', palmdoc.compression, '文本记录数:', palmdoc.numTextRecords);

  // 读取 MOBI 头部
  var mobi = getStruct(MOBI_HEADER, buffer.slice(record0Start + mobiHeaderOffset));
  console.log('MOBI 类型:', mobi.type, '版本:', mobi.version, '编码:', mobi.encoding);

  // 确定字符编码
  var encodingName = 'utf-8';
  if (mobi.encoding === 1252) {
    encodingName = 'windows-1252';
  } else if (mobi.encoding === 65001) {
    encodingName = 'utf-8';
  } else if (mobi.encoding !== 0 && mobi.encoding !== 65001) {
    // 其他编码，尝试使用 iconv-lite 风格的解码
    encodingName = 'utf-8';
  }

  console.log('使用字符编码:', encodingName);

  // 如果记录数异常，使用智能文本定位方法
  if (palmdoc.numTextRecords > 10000 || palmdoc.numTextRecords < 1) {
    console.log('记录数异常，使用智能文本定位方法');
    var region = findChineseTextRegion(buffer);
    var bestExtract = extractBestTextFromRegion(buffer, region.start, region.end);
    if (bestExtract && bestExtract.text.trim().length >= 50) {
      return cleanMobiHtmlText(bestExtract.text);
    }
    throw new Error('无法提取文本内容');
  }

  // 提取文本记录
  var fullText = '';
  var maxRecords = Math.min(palmdoc.numTextRecords, pdb.numRecords - 1);

  for (var rec = 1; rec <= maxRecords; rec++) {
    var recStart = offsets[rec];
    var recEnd = offsets[rec + 1];

    if (recStart >= recEnd || recStart >= buffer.length) {
      continue;
    }

    var recData = buffer.slice(recStart, recEnd);
    var decompressed;

    // 解压缩
    if (palmdoc.compression === 1) {
      // 无压缩
      decompressed = new Uint8Array(recData);
    } else if (palmdoc.compression === 2) {
      // PalmDOC 压缩
      decompressed = decompressPalmDOC(Array.from(recData));
    } else if (palmdoc.compression === 17480) {
      // Huff/CDIC 压缩 - 暂不支持
      console.log('Huff/CDIC 压缩暂不支持，跳过记录', rec);
      continue;
    } else {
      // 未知压缩，尝试直接使用
      decompressed = new Uint8Array(recData);
    }

    // 解码为字符串
    var text;
    try {
      // 尝试多种解码方式
      if (encodingName === 'utf-8') {
        text = Buffer.from(decompressed).toString('utf-8');
      } else if (encodingName === 'windows-1252') {
        text = Buffer.from(decompressed).toString('latin1');
      } else {
        // 尝试 UTF-16LE 和 UTF-16BE
        var utf16le = Buffer.from(decompressed).toString('utf16le');
        var utf16be = decodeUTF16BE(decompressed, 0, decompressed.length);

        // 选择中文更多的
        var chineseLE = (utf16le.match(/[\u4e00-\u9fff]/g) || []).length;
        var chineseBE = (utf16be.match(/[\u4e00-\u9fff]/g) || []).length;

        if (chineseBE > chineseLE) {
          text = utf16be;
        } else {
          text = utf16le;
        }
      }
    } catch (e) {
      console.log('解码记录', rec, '失败:', e.message);
      continue;
    }

    fullText += text;
  }

  console.log('原始文本长度:', fullText.length);

  // 清理 HTML 标签和提取文本
  return cleanMobiHtmlText(fullText);
}

// UTF-16BE 解码函数（支持代理对）
function decodeUTF16BE(buffer, start, end) {
  var result = '';
  var i = start;
  while (i < end - 1) {
    // 读取 UTF-16BE 编码的码点（高字节在前）
    var highByte = buffer[i];
    var lowByte = buffer[i + 1];
    var codeUnit = (highByte << 8) | lowByte;

    // 检查是否是高代理项（0xD800-0xDBFF）
    if (codeUnit >= 0xD800 && codeUnit <= 0xDBFF && i + 3 < end) {
      // 读取下一个低代理项
      var highByte2 = buffer[i + 2];
      var lowByte2 = buffer[i + 3];
      var codeUnit2 = (highByte2 << 8) | lowByte2;

      // 检查是否是低代理项（0xDC00-0xDFFF）
      if (codeUnit2 >= 0xDC00 && codeUnit2 <= 0xDFFF) {
        // 计算完整的 Unicode 码点
        var codePoint = 0x10000 + ((codeUnit - 0xD800) << 10) + (codeUnit2 - 0xDC00);
        result += String.fromCharCode(codePoint);
        i += 4; // 跳过代理对
        continue;
      }
    }

    // 普通字符（包括 BMP 字符）
    if (codeUnit > 0) {
      result += String.fromCharCode(codeUnit);
    }
    i += 2;
  }
  return result;
}

// 清理 MOBI HTML 文本
function cleanMobiHtmlText(html) {
  var text = html;

  // 解码 HTML 实体
  text = decodeHtmlEntities(text);

  // 移除 script 和 style 标签
  text = text.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');
  text = text.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');

  // 移除 MOBI 特殊标签
  text = text.replace(/<mbp:[^>]*>/gi, '\n\n');
  text = text.replace(/<\/mbp:[^>]*>/gi, '');

  // 处理页面分隔符
  text = text.replace(/<[^>]*mbp:pagebreak[^>]*>/gi, '\n\n---\n\n');

  // 移除所有 HTML 标签
  text = text.replace(/<[^>]+>/g, '');

  // 处理 HTML 实体
  text = text.replace(/&nbsp;/g, ' ')
             .replace(/&lt;/g, '<')
             .replace(/&gt;/g, '>')
             .replace(/&amp;/g, '&')
             .replace(/&quot;/g, '"')
             .replace(/&apos;/g, "'")
             .replace(/&mdash;/g, '—')
             .replace(/&ndash;/g, '–')
             .replace(/&hellip;/g, '...')
             .replace(/&copy;/g, '©')
             .replace(/&reg;/g, '®')
             .replace(/&trade;/g, '™');

  // 按行分割并清理
  var lines = text.split(/[\r\n]+/);
  var result = [];

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();

    // 跳过空行
    if (!line || line.length < 1) continue;

    // 跳过明显的版权信息行
    if (/^(ISBN|版权信息|图书馆|CIP|数据|版次|印次|开本|印张|字数)/.test(line)) continue;

    // 跳过纯数字或特殊符号行
    if (/^[\d\s\.\-\,\[\]\(\)]+$/.test(line) && line.length < 10) continue;

    // 跳过包含过多不可见字符的行
    var validChars = 0;
    for (var j = 0; j < line.length; j++) {
      var code = line.charCodeAt(j);
      if ((code >= 0x4e00 && code <= 0x9fff) || // 中文
          (code >= 65 && code <= 90) || // A-Z
          (code >= 97 && code <= 122) || // a-z
          (code >= 48 && code <= 57) || // 0-9
          code === 32 || // 空格
          (code >= 0x3000 && code <= 0x303f) || // 中文标点
          (code >= 0xff00 && code <= 0xffef)) { // 全角字符
        validChars++;
      }
    }

    if (validChars < line.length * 0.3) continue;

    result.push(line);
  }

  return result.join('\n');
}

// 保存 MOBI 文本
function saveMobiText(mobiPath, text) {
  // 清理多余空行
  text = cleanText(text);

  var outputPath = mobiPath.replace(/\.(mobi|azw|azw3)$/i, '.txt');
  fs.writeFileSync(outputPath, text, 'utf-8');
  console.log('文件已保存:', outputPath, '文本长度:', text.length);

  return { success: true, outputPath: outputPath, charCount: text.length };
}

// 清理文本
function cleanText(text) {
  // 移除控制字符
  text = text.replace(/[\x00-\x08\x0B-\x0C\x0E-\x1F\x7F-\x9F]/g, '');
  // 移除多余空白
  var lines = text.split(/[\r\n]+/);
  var cleanLines = [];
  for (var j = 0; j < lines.length; j++) {
    var line = lines[j].trim();
    if (line && line.length > 0) cleanLines.push(line);
  }
  return cleanLines.join('\n');
}

// ============================================
// 主转换函数
// ============================================
function convertEbook(filePath) {
  var ext = path.extname(filePath).toLowerCase();
  if (ext === '.epub') return convertEpub(filePath);
  if (ext === '.mobi' || ext === '.azw' || ext === '.azw3') return convertMobi(filePath);
  return { success: false, error: '不支持的格式: ' + ext + '，仅支持 EPUB、MOBI、AZW、AZW3' };
}

// ============================================
// uTools 导出配置
// ============================================
window.exports = {
  "ebook": {
    mode: "none",
    args: {
      enter: function(action) {
        console.log("=== 电子书转换插件启动 ===");
        console.log("action.type:", action.type);
        console.log("action.payload:", action.payload);

        // 保存选中的文件供界面使用（支持多文件）
        if (action.type === 'files' && action.payload) {
          // 确保 payload 是数组
          if (Array.isArray(action.payload)) {
            window.selectedFiles = action.payload;
            console.log("接收到 " + action.payload.length + " 个文件");
          } else {
            window.selectedFiles = [action.payload];
            console.log("接收到 1 个文件");
          }
        }
      }
    }
  }
};

// ============================================
// 暴露转换 API 给前端
// ============================================
window.ebookConvert = function(filePath) {
  return new Promise(function(resolve) {
    try {
      var result = convertEbook(filePath);
      resolve(result);
    } catch (e) {
      resolve({ success: false, error: e.message });
    }
  });
};

// 获取支持格式
window.getSupportedFormats = function() {
  return ['epub', 'mobi', 'azw', 'azw3'];
};

window.readTextPreview = function(filePath, maxChars) {
  return new Promise(function(resolve) {
    try {
      if (!filePath || typeof filePath !== 'string') {
        resolve({ success: false, error: '无效的文件路径' });
        return;
      }

      var limit = typeof maxChars === 'number' && maxChars > 0 ? Math.floor(maxChars) : 200000;
      fs.readFile(filePath, 'utf-8', function(err, data) {
        if (err) {
          resolve({ success: false, error: err.message });
          return;
        }

        var text = data || '';
        var truncated = text.length > limit;
        if (truncated) text = text.slice(0, limit);
        resolve({ success: true, text: text, truncated: truncated, charCount: (data || '').length, path: filePath });
      });
    } catch (e) {
      resolve({ success: false, error: e.message });
    }
  });
};

window.readEbookResultPreview = function(ebookPath, maxChars) {
  return new Promise(function(resolve) {
    try {
      if (!ebookPath || typeof ebookPath !== 'string') {
        resolve({ success: false, error: '无效的文件路径' });
        return;
      }
      var txtPath = ebookPath.replace(/\.[^.\\\/]+$/, '.txt');
      if (!fs.existsSync(txtPath)) {
        resolve({ success: false, error: '未找到对应的 TXT 文件', path: txtPath });
        return;
      }
      window.readTextPreview(txtPath, maxChars).then(resolve);
    } catch (e) {
      resolve({ success: false, error: e.message });
    }
  });
};

// 显示文件在资源管理器
window.showFileInExplorer = function(filePath) {
  // 使用 uTools 的 shellOpenPath 或 open 方法
  if (typeof utools !== 'undefined') {
    if (utools.shellOpenPath) {
      // 在文件夹中显示并选中文件
      utools.shellOpenPath(filePath);
    } else if (utools.shell) {
      utools.shell.showItemInFolder(filePath);
    } else {
      // 备用：使用 Node.js 的 childPackageManager 执行 explorer 命令
      var cp = require('child_process');
      var p = require('path');
      if (typeof process !== 'undefined' && process.platform === 'win32') {
        cp.execFile('explorer.exe', ['/select,' + filePath]);
      } else if (typeof process !== 'undefined' && process.platform === 'darwin') {
        cp.execFile('open', ['-R', filePath]);
      } else {
        cp.execFile('xdg-open', [p.dirname(filePath)]);
      }
    }
  }
};
