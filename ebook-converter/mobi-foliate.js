// MOBI 解析器 - 基于 foliate-js (适配 Node.js 环境)
// 纯 JavaScript 实现，无需外部依赖

// ============================================
// 常量定义 (来自 foliate-js)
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
  recordSize: [10, 2],
  encryption: [12, 2]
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
  localeRegion: [94, 1],
  localeLanguage: [95, 1],
  resourceStart: [108, 4],
  huffcdic: [112, 4],
  numHuffcdic: [116, 4],
  exthFlag: [128, 4],
  trailingFlags: [240, 4],
  indx: [244, 4]
};

var KF8_HEADER = {
  resourceStart: [108, 4],
  fdst: [192, 4],
  numFdst: [196, 4],
  frag: [248, 4],
  skel: [252, 4],
  guide: [260, 4]
};

var EXTH_HEADER = {
  magic: [0, 4],
  length: [4, 4],
  count: [8, 4]
};

var MOBI_ENCODING = {
  1252: 'windows-1252',
  65001: 'utf-8'
};

// ============================================
// 工具函数
// ============================================

// 连接 Uint8Array
function concatTypedArray(a, b) {
  var result = new Uint8Array(a.length + b.length);
  result.set(a);
  result.set(b, a.length);
  return result;
}

// 从 buffer 读取结构体
function getStruct(def, buffer) {
  var result = {};
  for (var key in def) {
    var item = def[key];
    var start = item[0];
    var len = item[1];

    if (item[2] === 'string') {
      result[key] = buffer.toString('utf8', start, start + len).replace(/\0.*$/, '');
    } else {
      // uint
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

// 读取无符号整数
function getUint(buffer) {
  if (!buffer || buffer.length === 0) return undefined;
  if (buffer.length === 4) return buffer.readUInt32BE(0);
  if (buffer.length === 2) return buffer.readUInt16BE(0);
  return buffer.readUInt8(0);
}

// 统计设置的位数
function countBitsSet(x) {
  var count = 0;
  for (; x > 0; x = x >> 1) if ((x & 1) === 1) count++;
  return count;
}

// 统计末尾未设置的位数
function countUnsetEnd(x) {
  var count = 0;
  while ((x & 1) === 0) x = x >> 1, count++;
  return count;
}

// 解码 HTML 实体
function unescapeHTML(str) {
  if (!str) return '';
  return str
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, function(m, n) { return String.fromCharCode(n); })
    .replace(/&#x([0-9a-fA-F]+);/g, function(m, h) { return String.fromCharCode(parseInt(h, 16)); });
}

// ============================================
// PalmDOC 解压缩 (来自 foliate-js)
// ============================================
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

// ============================================
// MOBI 解析主类
// ============================================
function MobiParser() {
  this.buffer = null;
  this.headers = null;
  this.offsets = [];
  this.decoder = null;
  this.decompress = null;
  this.removeTrailingEntries = null;
  this.start = 0;
  this.resourceStart = 0;
  this.unsupportedCompression = false;
  this.encrypted = false;
}

// 打开 MOBI 文件
MobiParser.prototype.open = function(buffer) {
  this.buffer = buffer;

  // 读取 PDB 头部
  var pdb = getStruct(PDB_HEADER, buffer.slice(0, 78));
  this.pdb = pdb;

  // 读取记录偏移表
  this.offsets = [];
  for (var j = 0; j < pdb.numRecords; j++) {
    var offset = buffer.readUInt32BE(78 + j * 8);
    this.offsets.push(offset);
  }
  // 添加文件末尾
  this.offsets.push(buffer.length);

  // 读取第一个记录
  var record0 = this.loadRecord(0);
  this.headers = this.getHeaders(record0);

  if (this.headers && this.headers.palmdoc && this.headers.palmdoc.encryption && this.headers.palmdoc.encryption !== 0) {
    this.encrypted = true;
    throw new Error('检测到加密/DRM，无法解析该文件');
  }

  // 检查是否是 KF8 组合文件
  var boundary = this.headers.exth ? this.headers.exth.boundary : null;
  var isKF8 = this.headers.mobi.version >= 8;

  if (!isKF8 && boundary != null && boundary < 0xFFFFFFFF) {
    try {
      // 尝试打开 KF8 部分
      var kf8Record = this.loadRecord(boundary);
      var kf8Headers = this.getHeaders(kf8Record);
      if (kf8Headers.mobi.version >= 8) {
        this.headers = kf8Headers;
        this.start = boundary;
        isKF8 = true;
      }
    } catch (e) {
      console.log('无法打开 KF8，使用 MOBI6');
    }
  }

  this.isKF8 = isKF8;
  this.setup();

  return this;
};

// 获取头部信息
MobiParser.prototype.getHeaders = function(buf) {
  var palmdoc = getStruct(PALMDOC_HEADER, buf);
  var mobi = getStruct(MOBI_HEADER, buf);

  if (mobi.magic !== 'MOBI') {
    throw new Error('无效的 MOBI 头部');
  }

  // 读取标题
  var titleOffset = mobi.titleOffset;
  var titleLength = mobi.titleLength;
  mobi.title = buf.slice(titleOffset, titleOffset + titleLength);

  // 读取 EXTH
  var exth = null;
  if (mobi.exthFlag & 0x40) {
    try {
      exth = this.getEXTH(buf.slice(mobi.length + 16), mobi.encoding);
    } catch (e) {
      console.log('EXTH 读取失败:', e.message);
    }
  }

  // 读取 KF8 头部
  var kf8 = null;
  if (mobi.version >= 8) {
    try {
      kf8 = getStruct(KF8_HEADER, buf);
    } catch (e) {
      console.log('KF8 头部读取失败:', e.message);
    }
  }

  return { palmdoc: palmdoc, mobi: mobi, exth: exth, kf8: kf8 };
};

// 读取 EXTH 记录
MobiParser.prototype.getEXTH = function(buf, encoding) {
  var header = getStruct(EXTH_HEADER, buf);
  if (header.magic !== 'EXTH') {
    throw new Error('无效的 EXTH 头部');
  }

  var decoder = this.getDecoder(encoding);
  var results = {};
  var offset = 12;

  for (var i = 0; i < header.count; i++) {
    var type = buf.readUInt32BE(offset);
    var length = buf.readUInt32BE(offset + 4);

    var data = buf.slice(offset + 8, offset + length);
    var value = decoder.decode(Buffer.from(data));

    // 只保存我们需要的字段
    if (type === 503) results.title = value; // 标题
    else if (type === 100) results.creator = value; // 作者
    else if (type === 106) results.date = value; // 日期
    else if (type === 121) results.boundary = buf.readUInt32BE(offset + 8); // KF8 边界

    offset += length;
    if (offset >= buf.length) break;
  }

  return results;
};

// 获取解码器
MobiParser.prototype.getDecoder = function(encoding) {
  var charset = MOBI_ENCODING[encoding] || 'utf-8';
  return {
    decode: function(buffer) {
      return Buffer.from(buffer).toString(charset);
    }
  };
};

// 设置解压器
MobiParser.prototype.setup = function() {
  var palmdoc = this.headers.palmdoc;
  var mobi = this.headers.mobi;

  this.decoder = this.getDecoder(mobi.encoding);
  this.resourceStart = mobi.resourceStart;

  // 设置解压缩函数
  var compression = palmdoc.compression;
  if (compression === 1) {
    this.decompress = function(f) { return f; };
  } else if (compression === 2) {
    this.decompress = decompressPalmDOC;
  } else if (compression === 17480) {
    this.unsupportedCompression = true;
    this.decompress = null;
  } else {
    this.decompress = function(f) { return f; };
  }

  // 设置移除尾部字节的函数
  var trailingFlags = mobi.trailingFlags;
  var multibyte = trailingFlags & 1;
  var numTrailingEntries = countBitsSet(trailingFlags >>> 1);

  var self = this;
  this.removeTrailingEntries = function(array) {
    var arr = array;

    // 移除尾部位
    for (var i = 0; i < numTrailingEntries; i++) {
      if (arr.length < 4) break;
      // 读取可变长度值（从末尾）
      var length = 0;
      var shift = 0;
      for (var j = arr.length - 1; j >= arr.length - 4 && j >= 0; j--) {
        var byte = arr[j];
        length = length | ((byte & 0x7F) << shift);
        if (byte & 0x80) break;
        shift += 7;
      }
      if (length > 0 && length <= arr.length) {
        arr = arr.subarray(0, arr.length - length);
      }
    }

    // 移除多字节标记
    if (multibyte && arr.length > 0) {
      var length = (arr[arr.length - 1] & 0x03) + 1;
      if (length <= arr.length) {
        arr = arr.subarray(0, arr.length - length);
      }
    }

    return arr;
  };
};

// 加载记录
MobiParser.prototype.loadRecord = function(index) {
  var actualIndex = this.start + index;
  if (actualIndex >= this.offsets.length - 1) {
    throw new Error('记录索引超出范围: ' + index);
  }
  var start = this.offsets[actualIndex];
  var end = this.offsets[actualIndex + 1];
  return this.buffer.slice(start, end);
};

// 加载文本记录
MobiParser.prototype.loadText = function(index) {
  if (this.unsupportedCompression) {
    throw new Error('不支持 Huff/CDIC 压缩（需要外部转换器）');
  }
  var buf = this.loadRecord(index + 1);
  var arr = new Uint8Array(buf);
  arr = this.removeTrailingEntries(arr);
  return this.decompress(Array.from(arr));
};

// 获取所有文本
MobiParser.prototype.getAllText = function() {
  var numTextRecords = this.headers.palmdoc.numTextRecords;
  var fullText = '';

  if (this.unsupportedCompression) {
    throw new Error('不支持 Huff/CDIC 压缩（需要外部转换器）');
  }

  for (var i = 0; i < numTextRecords; i++) {
    try {
      var decompressed = this.loadText(i);
      var text = this.decoder.decode(Buffer.from(decompressed));
      fullText += text;
    } catch (e) {
      console.log('加载记录 ' + i + ' 失败:', e.message);
    }
  }

  return fullText;
};

// 获取元数据
MobiParser.prototype.getMetadata = function() {
  var mobi = this.headers.mobi;
  var exth = this.headers.exth;

  return {
    identifier: mobi.uid.toString(),
    title: unescapeHTML(exth && exth.title ? exth.title : this.decoder.decode(Buffer.from(mobi.title))),
    author: exth && exth.creator ? unescapeHTML(exth.creator) : null,
    language: mobi.localeLanguage,
    version: mobi.version,
    encoding: mobi.encoding,
    isKF8: this.isKF8
  };
};

// ============================================
// 主解析函数
// ============================================
function parseMobiFile(buffer) {
  var parser = new MobiParser();
  parser.open(buffer);

  console.log('MOBI 解析信息:', parser.getMetadata());

  // 获取所有文本
  var text = parser.getAllText();

  console.log('原始文本长度:', text.length);

  return {
    text: text,
    metadata: parser.getMetadata()
  };
}

// 导出
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    MobiParser: MobiParser,
    parseMobiFile: parseMobiFile
  };
}
