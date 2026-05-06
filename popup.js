document.addEventListener('DOMContentLoaded', () => {
  const { syncKeys, localKeys, mergeConfig, getEndpoint } = DocBangConfig;

  // ==================== 基础设置 ====================
  const enabledToggle = document.getElementById('enabled');
  const statusDiv = document.getElementById('status');

  // Load saved settings
  chrome.storage.sync.get(['enabled'], (result) => {
    if (result.enabled !== undefined) enabledToggle.checked = result.enabled;
  });

  // 启用/禁用切换时自动保存
  enabledToggle.addEventListener('change', () => {
    const enabled = enabledToggle.checked;
    chrome.storage.sync.set({ enabled }, () => {
      showStatus(enabled ? '已启用' : '已禁用', 'success');
      setTimeout(() => statusDiv.className = 'status', 2000);
    });
  });

  function setStatus(element, message, type) {
    element.textContent = message;
    element.className = `status ${type}`;
    element.style.display = 'flex';
  }

  function showStatus(message, type) {
    setStatus(statusDiv, message, type);
  }

  // ==================== Tab 切换 ====================
  const tabs = document.querySelectorAll('.tab');
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      tabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');

      document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
      document.getElementById(`${tab.dataset.tab}-tab`).classList.add('active');

      if (tab.dataset.tab === 'history') {
        loadHistory();
      } else if (tab.dataset.tab === 'reference') {
        loadReferences();
      }
    });
  });

  // ==================== AI 配置管理 ====================
  const activateBtn = document.getElementById('activateBtn');
  const activationResult = document.getElementById('activationResult');
  const reactivateBtn = document.getElementById('reactivateBtn');
  const apiBaseUrlInput = document.getElementById('apiBaseUrl');
  const apiPathInput = document.getElementById('apiPath');
  const apiKeyInput = document.getElementById('apiKey');
  const apiModelInput = document.getElementById('apiModel');
  const apiTemperatureInput = document.getElementById('apiTemperature');

  function showActivationResult(message, type) {
    setStatus(activationResult, message, type);
  }

  function readAIConfigFromForm() {
    return mergeConfig({
      apiBaseUrl: apiBaseUrlInput.value,
      apiPath: apiPathInput.value,
      apiKey: apiKeyInput.value,
      apiModel: apiModelInput.value.trim(),
      apiTemperature: apiTemperatureInput.value
    });
  }

  function fillAIConfigForm(config = {}) {
    const merged = mergeConfig(config);
    apiBaseUrlInput.value = merged.apiBaseUrl;
    apiPathInput.value = merged.apiPath;
    apiKeyInput.value = merged.apiKey;
    apiModelInput.value = merged.apiModel;
    apiTemperatureInput.value = merged.apiTemperature;
  }

  function loadAIConfig() {
    chrome.storage.sync.get(syncKeys, (syncResult) => {
      chrome.storage.local.get(localKeys, (localResult) => {
        fillAIConfigForm({ ...syncResult, ...localResult });
      });
    });
  }

  function validateAIConfig(config) {
    if (!config.apiBaseUrl) return '请填写 Base URL';
    if (!/^https?:\/\//i.test(config.apiBaseUrl)) return 'Base URL 需要以 http:// 或 https:// 开头';
    if (!config.apiKey) return '请填写 API Key';
    if (!config.apiModel) return '请填写模型名称';
    if (Number.isNaN(config.apiTemperature) || config.apiTemperature < 0 || config.apiTemperature > 2) {
      return 'Temperature 需在 0 到 2 之间';
    }
    return '';
  }

  function persistAIConfig(config, callback) {
    const syncPayload = {};
    const localPayload = { apiKey: config.apiKey };

    syncKeys.forEach((key) => {
      if (key in config) syncPayload[key] = config[key];
    });

    chrome.storage.sync.set(syncPayload, () => {
      chrome.storage.local.set(localPayload, callback);
    });
  }

  async function testAIConnection(config) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(
        { type: 'docbang:testConnection', config },
        (response) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }

          if (!response?.ok) {
            reject(new Error(response?.error || '连接失败'));
            return;
          }

          resolve(response.data);
        }
      );
    });
  }

  activateBtn.addEventListener('click', () => {
    const config = readAIConfigFromForm();
    const error = validateAIConfig(config);
    if (error) {
      showActivationResult(error, 'error');
      return;
    }

    persistAIConfig(config, () => {
      showActivationResult('配置已保存', 'success');
    });
  });

  reactivateBtn.addEventListener('click', async () => {
    const config = readAIConfigFromForm();
    const error = validateAIConfig(config);
    if (error) {
      showActivationResult(error, 'error');
      return;
    }

    reactivateBtn.disabled = true;
    reactivateBtn.innerHTML = '<span class="ai-helper-spinner" style="width:16px;height:16px;border-width:2px;"></span> 测试中...';

    try {
      await testAIConnection(config);
      persistAIConfig(config, () => {
        showActivationResult('连接成功，已保存配置', 'success');
      });
    } catch (e) {
      showActivationResult(`连接失败：${e.message}`, 'error');
    } finally {
      reactivateBtn.disabled = false;
      reactivateBtn.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width:14px;height:14px;">
          <path d="M21 12a9 9 0 1 1-2.64-6.36"/>
          <polyline points="21 3 21 9 15 9"/>
        </svg>
        测试连接
      `;
    }
  });

  loadAIConfig();

  // ==================== 历史记录管理 ====================
  const historyList = document.getElementById('historyList');
  const clearHistoryBtn = document.getElementById('clearHistoryBtn');

  function loadHistory() {
    chrome.storage.local.get(['history'], (result) => {
      const history = result.history || [];
      renderHistoryList(history);
    });
  }

  function renderHistoryList(history) {
    if (history.length === 0) {
      historyList.innerHTML = `
        <div class="empty-tip">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10"/>
            <polyline points="12 6 12 12 16 14"/>
          </svg>
          <div>暂无历史记录</div>
        </div>`;
      return;
    }

    historyList.innerHTML = history.map((item, index) => `
      <div class="history-item" data-id="${index}">
        <div class="meta">
          <span class="type">${item.type}</span>
          <span class="time">${formatTime(item.time)}</span>
        </div>
        <div class="input">原文: ${escapeHtml(item.input)}</div>
        <div class="output">${escapeHtml(item.output)}</div>
      </div>
    `).join('');

    historyList.querySelectorAll('.history-item').forEach((el, index) => {
      el.addEventListener('click', () => {
        const item = history[index];
        navigator.clipboard.writeText(item.output).then(() => {
          el.style.background = '#F4F4F5';
          el.style.borderColor = '#E4E4E7';
          setTimeout(() => {
            el.style.background = '';
            el.style.borderColor = '';
          }, 500);
        });
      });
    });
  }

  function formatTime(isoString) {
    const date = new Date(isoString);
    const now = new Date();
    const diff = now - date;

    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
    if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
    return `${date.getMonth() + 1}/${date.getDate()} ${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
  }

  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  clearHistoryBtn.addEventListener('click', () => {
    if (confirm('确定要清空所有历史记录吗？')) {
      chrome.storage.local.set({ history: [] }, () => {
        loadHistory();
      });
    }
  });

  // ==================== 参文本管理 ====================
  const refName = document.getElementById('refName');
  const refContent = document.getElementById('refContent');
  const addRefBtn = document.getElementById('addRefBtn');
  const referenceList = document.getElementById('referenceList');

  function loadReferences() {
    chrome.storage.sync.get(['references'], (result) => {
      const references = result.references || [];
      renderReferenceList(references);
    });
  }

  function renderReferenceList(references) {
    if (references.length === 0) {
      referenceList.innerHTML = `
        <div class="empty-tip">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
            <polyline points="14 2 14 8 20 8"/>
          </svg>
          <div>暂无参考文本</div>
        </div>`;
      return;
    }

    referenceList.innerHTML = references.map((ref, index) => `
      <div class="reference-item" data-id="${index}">
        <span class="name">${escapeHtml(ref.name)}</span>
        <button class="delete-btn">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"/>
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
          </svg>
        </button>
      </div>
    `).join('');

    referenceList.querySelectorAll('.reference-item').forEach((el, index) => {
      el.querySelector('.delete-btn').addEventListener('click', () => {
        references.splice(index, 1);
        chrome.storage.sync.set({ references }, () => {
          renderReferenceList(references);
        });
      });
    });
  }

  addRefBtn.addEventListener('click', () => {
    const name = refName.value.trim();
    const content = refContent.value.trim();

    if (!name || !content) {
      alert('请填写名称和参考文本');
      return;
    }

    chrome.storage.sync.get(['references'], (result) => {
      const references = result.references || [];
      references.push({ name, content });
      chrome.storage.sync.set({ references }, () => {
        refName.value = '';
        refContent.value = '';
        renderReferenceList(references);
      });
    });
  });
});
