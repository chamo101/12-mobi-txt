// uTools 预加载脚本 - 电子书转TXT（完整版）
var fs = require('fs');
var path = require('path');
var zlib = require('zlib');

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
        result.push(line);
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
        result[key] = buffer.readUInt32LE(start);
      } else if (len === 2) {
        result[key] = buffer.readUInt16LE(start);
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
// MOBI 转 TXT (基于 foliate-js 解析逻辑)
// ============================================
function convertMobi(mobiPath) {
  try {
    console.log('=== 开始 MOBI 转换 ===');
    console.log('文件路径:', mobiPath);

    var buffer = fs.readFileSync(mobiPath);
    console.log('文件大小:', buffer.length, 'bytes');

    // 首先检查是否是 KF8/AZW3 (ZIP 格式)
    var zipText = tryParseAsZip(buffer);
    if (zipText && zipText.length > 500) {
      console.log('作为 ZIP/KF8 格式解析成功，文本长度:', zipText.length);
      return saveMobiText(mobiPath, zipText);
    }

    // 解析为标准 MOBI 格式
    var text = parseStandardMobi(buffer);
    if (!text || text.trim().length < 50) {
      return { success: false, error: '无法从 MOBI 文件中提取文本，可能使用了 DRM 保护或格式不支持' };
    }

    return saveMobiText(mobiPath, text);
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
      console.log('找到 HTML 文件:', htmlFiles.length);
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
    console.log('不是 ZIP 格式:', zipErr.message);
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
    var offset = buffer.readUInt32LE(78 + j * 8);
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
  var palmdoc = getStruct(PALMDOC_HEADER, buffer.slice(palmdocOffset));

  console.log('压缩类型:', palmdoc.compression, '文本记录数:', palmdoc.numTextRecords);

  // 读取 MOBI 头部
  var mobi = getStruct(MOBI_HEADER, buffer.slice(mobiHeaderOffset));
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

  // 如果记录数异常，使用备用方法
  if (palmdoc.numTextRecords > 10000 || palmdoc.numTextRecords < 1) {
    console.log('记录数异常，使用备用提取方法');
    return extractTextDirectly(buffer, encodingName);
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

// UTF-16BE 解码函数
function decodeUTF16BE(buffer, start, end) {
  var result = '';
  for (var i = start; i < end - 1; i += 2) {
    var codePoint = (buffer[i] << 8) | buffer[i + 1];
    if (codePoint > 0) {
      result += String.fromCharCode(codePoint);
    }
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

// 直接从 buffer 提取文本（备用方法）
function extractTextDirectly(buffer, preferredEncoding) {
  console.log('使用直接文本提取方法...');

  // 尝试多种编码和起始位置
  var options = [];
  var startPositions = [78, 100, 500, 1000, 2000, 5000];
  var encodings = ['utf-8', 'ucs2', 'utf16le'];

  for (var s = 0; s < startPositions.length; s++) {
    var startPos = startPositions[s];
    if (startPos >= buffer.length) break;

    for (var e = 0; e < encodings.length; e++) {
      try {
        var testEnd = Math.min(startPos + 10000, buffer.length);
        var testStr;

        if (encodings[e] === 'utf16be') {
          testStr = decodeUTF16BE(buffer, startPos, testEnd);
        } else {
          testStr = buffer.toString(encodings[e], startPos, testEnd);
        }

        // 计算可读字符比例
        var readableChars = 0;
        var chineseChars = 0;
        var hasHtml = false;
        var garbageChars = 0;

        // 检查前 5000 字符
        var checkLen = Math.min(testStr.length, 5000);
        for (var i = 0; i < checkLen; i++) {
          var code = testStr.charCodeAt(i);

          // 检查是否是中文字符
          if (code >= 0x4e00 && code <= 0x9fff) {
            chineseChars++;
            readableChars++;
          }
          // 检查是否是可读 ASCII
          else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) ||
                   (code >= 48 && code <= 57) || code === 10 || code === 13 || code === 32) {
            readableChars++;
          }
          // 检查是否是常见中文标点
          else if (code >= 0x3000 && code <= 0x303f) {
            readableChars++;
          }
          // 检查是否是乱码字符
          else if (code < 32 && code !== 9 && code !== 10 && code !== 13) {
            garbageChars++;
          }

          // 检查 HTML 标签
          if (i < checkLen - 1 && testStr[i] === '<') {
            var next = testStr[i + 1].toLowerCase();
            if (next === 'p' || next === 'd' || next === 'h' || next === 'b' ||
                next === 'i' || next === 's' || next === 'a' || next === '/') {
              hasHtml = true;
            }
          }
        }

        // 计算得分 - 优先选择中文字符最多的
        var score = chineseChars * 1000 + readableChars;
        if (hasHtml) score += 500;
        // 只有当乱码超过 30% 且中文字符很少时才扣分
        if (garbageChars > checkLen * 0.3 && chineseChars < 100) {
          score -= 10000;
        }

        console.log('编码:', encodings[e], '起始:', startPos, '中文:', chineseChars, '可读:', readableChars, '乱码:', garbageChars, '得分:', score);

        if (score > 0) {
          options.push({
            encoding: encodings[e],
            startPos: startPos,
            score: score,
            chineseChars: chineseChars
          });
        }
      } catch (err) {
        // 忽略编码错误
      }
    }
  }

  // 如果没有找到有效选项，返回空字符串
  if (options.length === 0) {
    throw new Error('无法提取文本内容');
  }

  // 选择得分最高的选项
  options.sort(function(a, b) { return b.score - a.score; });
  var best = options[0];

  console.log('最佳选项:', best.encoding, '起始位置:', best.startPos, '得分:', best.score);

  // 使用最佳编码和起始位置提取文本
  var fullText;
  var maxEnd = Math.min(buffer.length, best.startPos + 500000);

  if (best.encoding === 'utf16be') {
    fullText = decodeUTF16BE(buffer, best.startPos, maxEnd);
  } else {
    fullText = buffer.toString(best.encoding, best.startPos, maxEnd);
  }

  console.log('直接提取文本长度:', fullText.length);
  return cleanMobiHtmlText(fullText);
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
      var path = require('path');
      var dir = path.dirname(filePath);
      // Windows 资源管理器选中文件
      cp.exec('explorer /select,"' + filePath + '"');
    }
  }
};
