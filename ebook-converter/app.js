// 电子书转TXT - 前端脚本
(function() {
  'use strict';

  // 文件队列
  var fileQueue = [];
  var selectedIndex = -1;
  var currentPreviewPath = null;

  // 支持的文件扩展名
  var supportedExtensions = ['.epub', '.mobi', '.azw', '.azw3'];

  // 等待 DOM 加载完成
  function init() {
    var dropZone = document.getElementById('dropZone');
    var fileInput = document.getElementById('fileInput');
    var convertBtn = document.getElementById('convertBtn');
    var resultDiv = document.getElementById('result');
    var dropZoneText = document.getElementById('dropZoneText');
    var fileList = document.getElementById('fileList');
    var fileListItems = document.getElementById('fileListItems');
    var previewTitle = document.getElementById('previewTitle');
    var previewContent = document.getElementById('previewContent');
    var previewOpenBtn = document.getElementById('previewOpenBtn');

    if (!dropZone || !fileInput || !convertBtn || !resultDiv) {
      console.error('部分 DOM 元素未找到!');
      return;
    }

    if (previewOpenBtn) {
      previewOpenBtn.addEventListener('click', function() {
        if (!currentPreviewPath) return;
        if (window.showFileInExplorer) window.showFileInExplorer(currentPreviewPath);
      });
    }

    function setPreview(title, content) {
      if (previewTitle) previewTitle.textContent = title || '';
      if (previewContent) previewContent.textContent = content || '';
    }

    function setPreviewOpenable(path) {
      currentPreviewPath = path || null;
      if (!previewOpenBtn) return;
      previewOpenBtn.disabled = !(currentPreviewPath && window.showFileInExplorer);
    }

    function loadPreviewForFile(file) {
      if (!file) {
        setPreview('右侧显示提取内容预览', '');
        setPreviewOpenable(null);
        return;
      }

      if (file.status === 'error' && file.error) {
        setPreview(file.name || '提取内容预览', String(file.error));
        setPreviewOpenable(null);
        return;
      }

      setPreview(file.name || '提取内容预览', '正在加载...');
      setPreviewOpenable(null);

      var maxChars = 200000;
      var promise = null;

      if (file.outputPath && window.readTextPreview) {
        promise = window.readTextPreview(file.outputPath, maxChars);
      } else if (window.readEbookResultPreview) {
        promise = window.readEbookResultPreview(file.path, maxChars);
      } else if (window.readTextPreview) {
        var txtPath = file.path ? file.path.replace(/\.[^.\\\/]+$/, '.txt') : null;
        promise = window.readTextPreview(txtPath, maxChars);
      }

      if (!promise || typeof promise.then !== 'function') {
        setPreview(file.name || '提取内容预览', '预览功能未初始化');
        return;
      }

      promise.then(function(res) {
        if (!res || !res.success) {
          var errText = (res && res.error ? res.error : '读取失败');
          if (res && res.path) errText += '\n' + res.path;
          setPreview(file.name || '提取内容预览', errText);
          setPreviewOpenable(null);
          return;
        }

        var text = res.text || '';
        if (res.truncated) text += '\n\n[仅显示前 ' + maxChars + ' 字符]';
        setPreview(file.name || '提取内容预览', text);
        setPreviewOpenable(res.path || file.outputPath || null);
      });
    }

    // ============================================
    // 拖拽文件支持
    // ============================================
    dropZone.addEventListener('dragover', function(e) {
      e.preventDefault();
      e.stopPropagation();
      dropZone.classList.add('drag-over');
    });

    dropZone.addEventListener('dragleave', function(e) {
      e.preventDefault();
      e.stopPropagation();
      dropZone.classList.remove('drag-over');
    });

    dropZone.addEventListener('drop', function(e) {
      e.preventDefault();
      e.stopPropagation();
      dropZone.classList.remove('drag-over');

      var files = e.dataTransfer.files;
      if (files && files.length > 0) {
        handleFiles(Array.from(files));
      }
    });

    // ============================================
    // 粘贴支持（Ctrl+V）
    // ============================================
    document.addEventListener('paste', function(e) {
      var items = e.clipboardData.items;
      if (!items || items.length === 0) return;

      var files = [];
      for (var i = 0; i < items.length; i++) {
        var item = items[i];
        if (item.kind === 'file') {
          var file = item.getAsFile();
          if (file) files.push(file);
        }
      }

      if (files.length > 0) {
        e.preventDefault();
        handleFiles(files);

        // 显示粘贴反馈
        dropZone.classList.add('paste-mode');
        setTimeout(function() {
          dropZone.classList.remove('paste-mode');
        }, 500);
      }
    });

    // ============================================
    // 点击选择文件
    // ============================================
    dropZone.addEventListener('click', function() {
      fileInput.click();
    });

    // 文件选择变化
    fileInput.addEventListener('change', function(e) {
      if (e.target.files && e.target.files.length > 0) {
        handleFiles(Array.from(e.target.files));
        fileInput.value = '';
      }
    });

    // ============================================
    // 处理文件（过滤和添加到队列）
    // ============================================
    function handleFiles(files) {
      var validFiles = files.filter(function(file) {
        if (!file || !file.name) return false;
        var ext = '.' + file.name.split('.').pop().toLowerCase();
        return supportedExtensions.indexOf(ext) !== -1;
      });

      if (validFiles.length === 0) {
        showResult('不支持的文件格式，请选择 EPUB、MOBI、AZW、AZW3 文件', 'error');
        return;
      }

      var withPath = validFiles.filter(function(file) { return !!file.path; });
      if (withPath.length === 0) {
        showResult('无法获取文件路径，请使用拖拽或点击选择文件', 'error');
        return;
      }

      if (validFiles.length < files.length) {
        showResult('已添加 ' + validFiles.length + ' 个文件，跳过了 ' + (files.length - validFiles.length) + ' 个不支持的文件', 'success');
      }

      addFilesToList(withPath);
    }

    // 转换按钮点击
    convertBtn.addEventListener('click', function() {
      if (fileQueue.length === 0) {
        showResult('请先选择文件', 'error');
        return;
      }

      startBatchConversion();
    });

    // 添加文件到列表
    function addFilesToList(files) {
      files.forEach(function(file) {
        // 检查是否已存在
        var exists = fileQueue.some(function(f) { return f.path === file.path; });
        if (!exists) {
          fileQueue.push({
            path: file.path,
            name: file.name,
            status: 'pending', // pending, converting, success, error
            outputPath: null,
            error: null
          });
        }
      });

      renderFileList();
      updateDropZoneText();
    }

    // 渲染文件列表
    function renderFileList() {
      if (fileQueue.length === 0) {
        fileList.style.display = 'none';
        selectedIndex = -1;
        loadPreviewForFile(null);
        return;
      }

      fileList.style.display = 'block';
      fileListItems.innerHTML = '';

      fileQueue.forEach(function(file, index) {
        var item = document.createElement('div');
        item.className = 'file-item' + (index === selectedIndex ? ' selected' : '');
        item.setAttribute('data-index', String(index));
        if (file.status === 'error' && file.error) item.title = String(file.error);

        var statusClass = 'file-item-status ' + file.status;
        var statusText = getStatusText(file.status);

        var nameHtml = '<span class="file-item-name">' + escapeHtml(file.name) + '</span>';

        item.innerHTML =
          nameHtml +
          '<span class="' + statusClass + '">' + statusText + '</span>' +
          '<span class="file-item-remove" data-index="' + index + '">×</span>';

        fileListItems.appendChild(item);
      });

      var fileItems = fileListItems.querySelectorAll('.file-item');
      fileItems.forEach(function(el) {
        el.addEventListener('click', function() {
          var idxStr = el.getAttribute('data-index');
          var idx = idxStr ? parseInt(idxStr, 10) : -1;
          if (!(idx >= 0 && idx < fileQueue.length)) return;
          selectedIndex = idx;
          renderFileList();
          loadPreviewForFile(fileQueue[selectedIndex]);
        });
      });

      // 绑定删除事件
      var removeBtns = fileListItems.querySelectorAll('.file-item-remove');
      removeBtns.forEach(function(btn) {
        btn.addEventListener('click', function(e) {
          e.stopPropagation();
          var index = parseInt(btn.getAttribute('data-index'));
          fileQueue.splice(index, 1);
          if (selectedIndex === index) selectedIndex = -1;
          if (selectedIndex > index) selectedIndex--;
          renderFileList();
          updateDropZoneText();
          if (selectedIndex === -1) loadPreviewForFile(null);
        });
      });
    }

    // 更新拖放区域文字
    function updateDropZoneText() {
      if (fileQueue.length === 0) {
        dropZoneText.textContent = '点击选择、拖拽文件或粘贴（支持多选）';
      } else {
        dropZoneText.textContent = '已选择 ' + fileQueue.length + ' 个文件，点击继续添加';
      }
    }

    // 获取状态文字
    function getStatusText(status) {
      var statusMap = {
        'pending': '待转换',
        'converting': '转换中...',
        'success': '成功',
        'error': '失败'
      };
      return statusMap[status] || status;
    }

    // HTML 转义
    function escapeHtml(text) {
      var div = document.createElement('div');
      div.textContent = text;
      return div.innerHTML;
    }

    // 批量转换
    function startBatchConversion() {
      convertBtn.disabled = true;
      convertBtn.textContent = '转换中...';

      var pendingFiles = fileQueue.filter(function(f) { return f.status === 'pending' || f.status === 'error'; });

      if (pendingFiles.length === 0) {
        showResult('没有需要转换的文件', 'error');
        convertBtn.disabled = false;
        convertBtn.textContent = '开始转换';
        return;
      }

      fileQueue.forEach(function(f) {
        if (f.status === 'error') {
          f.status = 'pending';
          f.error = null;
        }
      });

      var successCount = 0;
      var errorCount = 0;

      function convertNext() {
        var nextFile = fileQueue.find(function(f) { return f.status === 'pending'; });

        if (!nextFile) {
          // 全部完成
          convertBtn.disabled = false;
          convertBtn.textContent = '开始转换';
          showResult('批量转换完成！成功: ' + successCount + ', 失败: ' + errorCount + '\nTXT 文件已保存到源文件相同目录', successCount > 0 ? 'success' : 'error');
          return;
        }

        nextFile.status = 'converting';
        nextFile.error = null;
        renderFileList();

        if (typeof window.ebookConvert === 'function') {
          window.ebookConvert(nextFile.path).then(function(res) {
            if (res.success) {
              nextFile.status = 'success';
              nextFile.outputPath = res.outputPath;
              successCount++;
            } else {
              nextFile.status = 'error';
              nextFile.error = res && res.error ? res.error : '转换失败';
              errorCount++;
            }

            renderFileList();
            if (selectedIndex >= 0 && selectedIndex < fileQueue.length && fileQueue[selectedIndex] === nextFile) {
              loadPreviewForFile(nextFile);
            }

            // 延迟一点再处理下一个，让 UI 更新
            setTimeout(convertNext, 100);
          })['catch'](function(err) {
            console.error('转换异常:', nextFile.name, err);
            nextFile.status = 'error';
            nextFile.error = err && err.message ? err.message : '转换异常';
            errorCount++;
            renderFileList();
            if (selectedIndex >= 0 && selectedIndex < fileQueue.length && fileQueue[selectedIndex] === nextFile) {
              loadPreviewForFile(nextFile);
            }
            setTimeout(convertNext, 100);
          });
        } else {
          nextFile.status = 'error';
          errorCount++;
          renderFileList();
          showResult('转换功能未初始化', 'error');
          convertBtn.disabled = false;
          convertBtn.textContent = '开始转换';
        }
      }

      convertNext();
    }

    // 显示结果
    function showResult(text, type) {
      resultDiv.textContent = text;
      resultDiv.className = 'result show ' + type;
    }

    // 检查是否有预选文件（uTools 右键菜单传入）
    if (window.selectedFiles && window.selectedFiles.length > 0) {
      // 将文件路径转换为文件对象格式
      var files = window.selectedFiles.map(function(filePath) {
        var fileName = filePath.split(/[\/\\]/).pop();
        return {
          path: filePath,
          name: fileName
        };
      });

      addFilesToList(files);
      // 清除预选文件，避免重复
      window.selectedFiles = [];
    }
  }

  // DOMContentLoaded 时初始化
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() {
      init();
    });
  } else {
    init();
  }

})();
