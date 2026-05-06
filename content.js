/**
 * Docbang - Chrome 浏览器扩展
 *
 * 功能：在企微文档、飞书文档、钉钉文档等网站中划词后调用 AI 进行文档处理
 *
 * 使用方法：
 * 1. 选中文字
 * 2. 双击 Cmd 键（Mac）或 Ctrl 键（Windows）
 * 3. 选择一级分类，再选择具体操作
 * 4. 取消选中后 Cmd+V 粘贴结果
 */

(function() {
  'use strict';

  // ==================== 常量配置模块 ====================

  const { defaults, syncKeys, localKeys, mergeConfig, getEndpoint } = DocBangConfig;

  const CONFIG = {
    // 时间相关
    DOUBLE_CMD_INTERVAL: 400,      // 双击 Cmd 间隔
    FLOAT_BTN_TIMEOUT: 3000,       // 浮动按钮自动消失时间
    TOAST_DURATION: 3000,          // Toast 显示时长
    COPY_DETECT_WINDOW: 10000,     // 复制检测窗口时间
    CLIPBOARD_READ_DELAY: 50,      // 剪贴板读取延迟
    SELECTION_CHECK_DELAY: 10,     // 选中检测延迟
    COPY_FEEDBACK_DELAY: 1500,     // 复制反馈延迟
    AUTO_PASTE_DELAY: 100,         // 自动粘贴延迟

    // 限制相关
    HISTORY_LIMIT: 50,             // 历史记录最大条数
    INPUT_SLICE_LIMIT: 500,        // 输入文本截取长度
    OUTPUT_SLICE_LIMIT: 2000,      // 输出文本截取长度
    CONTEXT_PREVIEW_LIMIT: 200,    // 上下文预览长度

    // API 相关
    API_TIMEOUT: 30000,            // API 超时时间
    API_RETRY_COUNT: 2,            // API 重试次数
    API_RETRY_DELAY: 1000,         // API 重试延迟

    // 性能相关
    THROTTLE_DELAY: 16,            // 节流延迟 (约60fps)

    DEFAULT_MAX_TOKENS: 2048
  };

  // ==================== AI 配置模块 ====================

  /** 当前配置 */
  let userConfig = mergeConfig({ enabled: true });

  function hasAIConfig() {
    return Boolean(userConfig.apiBaseUrl && userConfig.apiPath && userConfig.apiModel && userConfig.apiKey);
  }

  function showAIConfigPrompt() {
    showToast('请先在插件弹窗中配置你的 AI 接口', 'error');
  }

  // ==================== 用户配置模块 ====================

  /** 参考文本列表 */
  let references = [];

  /** 保存历史记录 */
  function saveHistory(type, input, output) {
    if (typeof chrome !== 'undefined' && chrome.storage) {
      chrome.storage.local.get(['history'], (result) => {
        const history = result.history || [];
        history.unshift({
          id: Date.now(),
          type,
          input: input.slice(0, CONFIG.INPUT_SLICE_LIMIT),
          output: output.slice(0, CONFIG.OUTPUT_SLICE_LIMIT),
          time: new Date().toISOString()
        });
        if (history.length > CONFIG.HISTORY_LIMIT) history.length = CONFIG.HISTORY_LIMIT;
        chrome.storage.local.set({ history });
      });
    }
  }

  function applyConfigUpdate(config = {}) {
    const merged = mergeConfig({ ...userConfig, ...config });
    userConfig = {
      ...userConfig,
      ...merged,
      enabled: config.enabled ?? userConfig.enabled
    };
  }

  /** 从 Chrome storage 加载配置 */
  function loadConfig() {
    if (typeof chrome !== 'undefined' && chrome.storage) {
      chrome.storage.sync.get([...syncKeys, 'references'], (syncResult) => {
        chrome.storage.local.get(localKeys, (localResult) => {
          if (syncResult.references) references = syncResult.references;
          applyConfigUpdate({ ...syncResult, ...localResult, enabled: syncResult.enabled ?? userConfig.enabled });
        });
      });
    }
  }

  /** 监听配置变化 */
  function watchConfigChanges() {
    if (typeof chrome !== 'undefined' && chrome.storage) {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === 'sync') {
          const nextConfig = {};
          syncKeys.forEach((key) => {
            if (changes[key]) nextConfig[key] = changes[key].newValue;
          });
          if (changes.enabled) nextConfig.enabled = changes.enabled.newValue;
          if (changes.references) references = changes.references.newValue || [];
          applyConfigUpdate(nextConfig);
          return;
        }

        if (areaName === 'local') {
          const nextConfig = {};
          localKeys.forEach((key) => {
            if (changes[key]) nextConfig[key] = changes[key].newValue;
          });
          applyConfigUpdate(nextConfig);
        }
      });
    }
  }

  // ==================== UI 状态管理模块 ====================

  const UIState = {
    menu: null,
    submenu: null,
    thirdMenu: null,
    result: null,
    chat: null,
    floatBtn: null,
    chatHistory: [],
    lastMousePosition: { x: 0, y: 0 },
    selectedText: '',
    triggerSource: null,  // 记录触发来源: 'canvas' | 'normal' | null
    lastFocusedElement: null,  // 记录触发前的焦点元素

    removeMenu() {
      if (this.menu) {
        this.menu.remove();
        this.menu = null;
      }
      if (this.submenu) {
        this.submenu.remove();
        this.submenu = null;
      }
      if (this.thirdMenu) {
        this.thirdMenu.remove();
        this.thirdMenu = null;
      }
    },

    removeResult() {
      if (this.result) {
        this.result.remove();
        this.result = null;
      }
    },

    removeChat() {
      if (this.chat) {
        this.chat.remove();
        this.chat = null;
        this.chatHistory = [];
      }
    },

    removeFloatBtn() {
      if (this.floatBtn) {
        this.floatBtn.remove();
        this.floatBtn = null;
      }
    },

    removeAll() {
      this.removeMenu();
      this.removeResult();
      this.removeChat();
      this.removeFloatBtn();
    }
  };

  // ==================== 工具函数模块 ====================

  /** HTML 转义（防 XSS） */
  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  /** 节流函数 */
  function throttle(fn, delay = CONFIG.THROTTLE_DELAY) {
    let lastCall = 0;
    return function(...args) {
      const now = Date.now();
      if (now - lastCall >= delay) {
        lastCall = now;
        return fn.apply(this, args);
      }
    };
  }

  /** 防抖函数 */
  function debounce(fn, delay) {
    let timer = null;
    return function(...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), delay);
    };
  }

  /** 调整元素位置，防止超出屏幕 */
  function adjustElementPosition(element, position) {
    const rect = element.getBoundingClientRect();

    if (rect.right > window.innerWidth) {
      element.style.left = `${window.innerWidth - rect.width - 10}px`;
      element.style.transform = 'none';
    }
    if (rect.left < 0) {
      element.style.left = '10px';
      element.style.transform = 'none';
    }
    if (rect.bottom > window.innerHeight) {
      element.style.top = `${position.y - rect.height - 20}px`;
    }
  }

  // ==================== 操作定义模块 ====================

  // ==================== SVG 图标模块 ====================

  const ICONS = {
    write: '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19l7-7 3 3-7 7-3-3z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/><path d="M2 2l7.586 7.586"/><circle cx="11" cy="11" r="2"/></svg>',
    optimize: '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.912 5.813a2 2 0 0 0 1.275 1.275L21 12l-5.813 1.912a2 2 0 0 0-1.275 1.275L12 21l-1.912-5.813a2 2 0 0 0-1.275-1.275L3 12l5.813-1.912a2 2 0 0 0 1.275-1.275L12 3z"/></svg>',
    understand: '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    format: '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>',
    translate: '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>',
    chat: '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    scene: '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>',
    copy: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    check: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    close: '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    arrow: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>',
    send: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>',
    ai: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>'
  };

  /**
   * 分层菜单结构（简化版）
   * 一级菜单 -> 二级操作（扁平化，无三级）
   */
  const MENU_STRUCTURE = {
    write: {
      label: '写作',
      icon: 'write',
      children: {
        continue: { label: '续写', prompt: (text) => `续写以下内容，约100字，直接返回续写部分，不要任何解释：\n\n${text}` },
        expand: { label: '补充', prompt: (text) => `补充扩展以下内容，直接返回完整结果，不要任何解释：\n\n${text}` },
        outline: { label: '大纲', prompt: (text) => `生成大纲，直接返回大纲，不要任何解释：\n\n${text}` },
        reply: { label: '回复', prompt: (text) => `生成回复，直接返回回复内容，不要任何解释：\n\n${text}` }
      }
    },
    optimize: {
      label: '优化',
      icon: 'optimize',
      children: {
        enhance: { label: '文本优化', prompt: (text) => `优化以下内容，直接返回结果，不要任何解释：\n\n${text}` },
        simplify: { label: '精简', prompt: (text) => `精简以下内容，直接返回精简结果，不要任何解释：\n\n${text}` },
        proofread: { label: '查错', prompt: (text) => `检查错别字和语病，直接返回修正后的内容，不要任何解释：\n\n${text}` },
        format: { label: '排版', prompt: (text) => `排版以下内容（加标点、分段、中英文加空格），直接返回排版结果，不要任何解释：\n\n${text}` }
      }
    },
    understand: {
      label: '理解',
      icon: 'understand',
      children: {
        summarize: { label: '总结', prompt: (text) => `总结要点，直接返回总结，不要任何解释：\n\n${text}` },
        explain: { label: '解释', prompt: (text) => `用通俗语言解释，直接返回解释，不要任何解释说明：\n\n${text}` },
        extract: { label: '提取', prompt: (text) => `提取关键信息，直接返回提取结果，不要任何解释：\n\n${text}` }
      }
    },
    format: {
      label: '格式',
      icon: 'format',
      children: {
        toList: { label: '转列表', prompt: (text) => `转为列表格式，直接返回列表，不要任何解释：\n\n${text}` },
        toTable: { label: '转表格', prompt: (text) => `转为Markdown表格，直接返回表格，不要任何解释：\n\n${text}` },
        addTitle: { label: '加标题', prompt: (text) => `为每段加小标题，直接返回结果，不要任何解释：\n\n${text}` }
      }
    },
    translate: {
      label: '翻译',
      icon: 'translate',
      children: {
        zhEn: { label: '中英互译', prompt: (text) => `翻译（中译英或英译中），直接返回译文，不要任何解释：\n\n${text}` },
        toJa: { label: '译日语', prompt: (text) => `翻译成日语，直接返回译文，不要任何解释：\n\n${text}` },
        toKo: { label: '译韩语', prompt: (text) => `翻译成韩语，直接返回译文，不要任何解释：\n\n${text}` }
      }
    },
    chat: {
      label: '提问',
      icon: 'chat',
      children: null
    },
    scene: {
      label: '场景',
      icon: 'scene',
      children: {
        report: {
          label: '日常汇报',
          children: {
            daily: { label: '日报周报', prompt: (text) => `将以下内容整理成日报/周报格式，包含「今日成果」「遇到问题」「明日计划」三个部分，语言简洁专业，直接返回结果：\n\n${text}` },
            workReport: { label: '工作汇报', prompt: (text) => `将以下内容整理成工作汇报格式，突出成果和价值，条理清晰，直接返回结果：\n\n${text}` },
            progress: { label: '项目进展', prompt: (text) => `将以下内容整理成项目进展汇报，包含「完成情况」「当前进度」「风险问题」「下步计划」，直接返回结果：\n\n${text}` }
          }
        },
        meeting: {
          label: '会议相关',
          children: {
            minutes: { label: '会议纪要', prompt: (text) => `将以下内容整理成会议纪要格式，包含「会议主题」「参会人员」「讨论内容」「决议事项」「待办跟进」，直接返回结果：\n\n${text}` },
            invite: { label: '会议邀请', prompt: (text) => `根据以下内容生成会议邀请，包含会议主题、时间、地点、参会人、议程，语气正式，直接返回结果：\n\n${text}` },
            summary: { label: '会议总结', prompt: (text) => `将以下会议内容整理成总结，提炼关键结论和后续行动项，直接返回结果：\n\n${text}` }
          }
        },
        communication: {
          label: '沟通表达',
          children: {
            politeReply: { label: '委婉回复', prompt: (text) => `针对以下内容生成一个委婉、得体的回复，保持专业和礼貌，直接返回结果：\n\n${text}` },
            politeUrge: { label: '委婉催促', prompt: (text) => `针对以下事项生成一个委婉的催促消息，既表达紧迫性又不失礼貌，直接返回结果：\n\n${text}` },
            thanks: { label: '感谢信', prompt: (text) => `根据以下内容生成一封感谢信，真诚、得体、专业，直接返回结果：\n\n${text}` },
            apology: { label: '道歉说明', prompt: (text) => `根据以下情况生成一个道歉说明，诚恳、有担当、并提出改进措施，直接返回结果：\n\n${text}` }
          }
        },
        formal: {
          label: '正式公文',
          children: {
            notice: { label: '通知公告', prompt: (text) => `将以下内容整理成正式的通知公告格式，语言规范、结构清晰，直接返回结果：\n\n${text}` },
            email: { label: '正式邮件', prompt: (text) => `将以下内容改写成正式的工作邮件，包含主题、正文、结束语，语气专业得体，直接返回结果：\n\n${text}` },
            leave: { label: '请假申请', prompt: (text) => `根据以下信息生成请假申请，包含请假类型、时间、原因、工作交接安排，直接返回结果：\n\n${text}` }
          }
        },
        planning: {
          label: '目标规划',
          children: {
            okr: { label: 'OKR目标', prompt: (text) => `将以下内容转化为OKR格式，包含1个Objective和3-5个可量化的Key Results，直接返回结果：\n\n${text}` },
            proposal: { label: '项目方案', prompt: (text) => `将以下内容整理成项目方案，包含「背景目标」「方案内容」「执行计划」「资源需求」「预期效果」，直接返回结果：\n\n${text}` },
            prd: { label: '需求文档', prompt: (text) => `将以下内容整理成需求文档格式，包含「需求背景」「用户场景」「功能描述」「验收标准」，直接返回结果：\n\n${text}` }
          }
        }
      }
    }
  };

  /**
   * 智能指令映射
   */
  const COMMANDS = [
    // 写作类
    { pattern: /^[\/／]续写\s*/i, category: 'write', op: 'continue' },
    { pattern: /^[\/／]补充\s*/i, category: 'write', op: 'expand' },
    { pattern: /^[\/／]大纲\s*/i, category: 'write', op: 'outline' },
    { pattern: /^[\/／]回复\s*/i, category: 'write', op: 'reply' },
    // 优化类
    { pattern: /^[\/／]改写\s*/i, category: 'optimize', op: 'rewrite' },
    { pattern: /^[\/／]润色\s*/i, category: 'optimize', op: 'polish' },
    { pattern: /^[\/／]精简\s*/i, category: 'optimize', op: 'simplify' },
    { pattern: /^[\/／]查错\s*/i, category: 'optimize', op: 'proofread' },
    { pattern: /^[\/／]排版\s*/i, category: 'optimize', op: 'format' },
    // 理解类
    { pattern: /^[\/／]总结\s*/i, category: 'understand', op: 'summarize' },
    { pattern: /^[\/／]解释\s*/i, category: 'understand', op: 'explain' },
    { pattern: /^[\/／]提取\s*/i, category: 'understand', op: 'extract' },
    // 格式类
    { pattern: /^[\/／]列表\s*/i, category: 'format', op: 'toList' },
    { pattern: /^[\/／]表格\s*/i, category: 'format', op: 'toTable' },
    { pattern: /^[\/／]标题\s*/i, category: 'format', op: 'addTitle' },
    // 翻译类
    { pattern: /^[\/／]翻译\s*/i, category: 'translate', op: 'zhEn' },
    { pattern: /^[\/／]日语\s*/i, category: 'translate', op: 'toJa' },
    { pattern: /^[\/／]韩语\s*/i, category: 'translate', op: 'toKo' },
    // 特殊
    { pattern: /^[\/／]问\s*/i, category: 'chat', op: null },
    { pattern: /^[\/／]写\s*/i, category: 'free', op: 'write' },
    { pattern: /^[\/／]ai\s*/i, category: 'free', op: 'free' }
  ];

  /**
   * 解析智能指令
   */
  function parseCommand(text) {
    for (const cmd of COMMANDS) {
      if (cmd.pattern.test(text)) {
        return {
          category: cmd.category,
          op: cmd.op,
          content: text.replace(cmd.pattern, '').trim()
        };
      }
    }
    return null;
  }

  // ==================== 剪贴板模块 ====================

  async function getClipboardText() {
    try {
      return (await navigator.clipboard.readText()).trim();
    } catch (e) {
      console.error('AI划词助手: 读取剪贴板失败', e);
      return '';
    }
  }

  /**
   * 检测文本是否包含 Markdown 表格
   */
  function containsMarkdownTable(text) {
    const lines = text.trim().split('\n');
    if (lines.length < 2) return false;
    // 检测是否有 | 分隔的行和分隔线 |---|
    const hasTableRow = lines.some(line => line.includes('|'));
    const hasSeparator = lines.some(line => /\|[\s\-:]+\|/.test(line));
    return hasTableRow && hasSeparator;
  }

  /**
   * 将 Markdown 表格转换为 HTML 表格（企微兼容格式）
   */
  function markdownTableToHtml(text) {
    const lines = text.trim().split('\n').filter(line => line.trim() && line.includes('|'));

    // 找到分隔线位置
    let separatorIndex = lines.findIndex(line => /^[\s]*\|[\s\-:]+\|/.test(line));
    if (separatorIndex === -1) separatorIndex = 1;

    const headerLines = lines.slice(0, separatorIndex);
    const bodyLines = lines.slice(separatorIndex + 1);

    // 解析单元格
    const parseRow = (line) => {
      return line.split('|').map(cell => cell.trim()).filter((cell, i, arr) => i > 0 && i < arr.length - 1 || (arr.length === 2 && i === 1));
    };

    // 构建完整 HTML（使用 Google Docs 兼容格式）
    let html = `<meta charset="utf-8"><table style="border-collapse: collapse; width: 100%;">`;

    // 表头
    if (headerLines.length > 0) {
      html += '<thead>';
      for (const line of headerLines) {
        const cells = parseRow(line);
        html += '<tr>';
        for (const cell of cells) {
          html += `<th style="border: 1px solid #000; padding: 8px; background-color: #f5f5f5; font-weight: bold;">${cell}</th>`;
        }
        html += '</tr>';
      }
      html += '</thead>';
    }

    // 表体
    if (bodyLines.length > 0) {
      html += '<tbody>';
      for (const line of bodyLines) {
        const cells = parseRow(line);
        html += '<tr>';
        for (const cell of cells) {
          html += `<td style="border: 1px solid #000; padding: 8px;">${cell}</td>`;
        }
        html += '</tr>';
      }
      html += '</tbody>';
    }

    html += '</table>';
    return html;
  }

  /**
   * 复制到剪贴板（支持富文本表格）
   */
  async function copyToClipboard(text) {
    // 检测是否包含表格
    const isTable = containsMarkdownTable(text);

    if (isTable) {
      // 表格：尝试 HTML 复制
      const html = markdownTableToHtml(text);
      if (copyHtmlToClipboard(html)) {
        return true;
      }
    }

    // 非表格或HTML复制失败：多种方式尝试纯文本
    // 方式1: Clipboard API
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      console.warn('AI划词助手: Clipboard API 失败', e);
    }

    // 方式2: execCommand fallback
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.cssText = 'position:fixed;left:-9999px;top:-9999px;';
      document.body.appendChild(textarea);
      textarea.select();
      const success = document.execCommand('copy');
      document.body.removeChild(textarea);
      if (success) return true;
    } catch (e) {
      console.warn('AI划词助手: execCommand 失败', e);
    }

    console.error('AI划词助手: 所有复制方式都失败');
    return false;
  }

  /**
   * 通过隐藏元素复制 HTML 到剪贴板
   */
  function copyHtmlToClipboard(html) {
    try {
      const container = document.createElement('div');
      container.innerHTML = html;
      container.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
      document.body.appendChild(container);

      const range = document.createRange();
      range.selectNodeContents(container);

      const selection = window.getSelection();
      const oldRanges = [];
      for (let i = 0; i < selection.rangeCount; i++) {
        oldRanges.push(selection.getRangeAt(i).cloneRange());
      }

      selection.removeAllRanges();
      selection.addRange(range);

      const success = document.execCommand('copy');

      selection.removeAllRanges();
      oldRanges.forEach(r => selection.addRange(r));

      document.body.removeChild(container);
      return success;
    } catch (e) {
      console.warn('AI划词助手: HTML复制失败', e);
      return false;
    }
  }

  // ==================== UI 组件模块 ====================

  /**
   * 显示 Toast 提示
   */
  function showToast(message, type = 'success') {
    document.querySelectorAll('.ai-helper-toast').forEach(t => t.remove());

    const toast = document.createElement('div');
    toast.className = `ai-helper-toast${type === 'error' ? ' error' : ''}`;
    toast.textContent = message;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), CONFIG.TOAST_DURATION);
  }

  /**
   * 显示浮动按钮（选中文字后出现）
   */
  function showFloatBtn(position, text) {
    UIState.removeFloatBtn();

    const btn = document.createElement('div');
    btn.className = 'ai-helper-float-btn';
    btn.innerHTML = `BANG`;
    btn.style.left = `${position.x}px`;
    btn.style.top = `${position.y}px`;

    btn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      UIState.removeFloatBtn();
      createMenu({ x: position.x, y: position.y + 10 }, text);
    };

    document.body.appendChild(btn);
    UIState.floatBtn = btn;

    // 自动消失
    setTimeout(() => {
      if (UIState.floatBtn === btn) {
        UIState.removeFloatBtn();
      }
    }, CONFIG.FLOAT_BTN_TIMEOUT);
  }

  /**
   * 使元素可拖动
   */
  function makeDraggable(element, handle) {
    let isDragging = false;
    let startX, startY, initialX, initialY;

    handle.style.cursor = 'move';

    handle.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      isDragging = true;
      startX = e.clientX;
      startY = e.clientY;
      const rect = element.getBoundingClientRect();
      initialX = rect.left;
      initialY = rect.top;
      e.preventDefault();
    });

    const onMouseMove = throttle((e) => {
      if (!isDragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      element.style.left = `${initialX + dx}px`;
      element.style.top = `${initialY + dy}px`;
      element.style.transform = 'none';
    });

    document.addEventListener('mousemove', onMouseMove);

    document.addEventListener('mouseup', () => {
      isDragging = false;
    });
  }

  /**
   * 创建一级菜单
   */
  function createMenu(position, text) {
    UIState.removeMenu();
    UIState.removeResult();
    UIState.removeChat();
    UIState.selectedText = text;

    const menu = document.createElement('div');
    menu.className = 'ai-helper-menu ai-helper-menu-primary';
    menu.style.left = `${position.x}px`;
    menu.style.top = `${position.y}px`;
    menu.style.transform = 'translateX(-50%)';

    // 创建一级菜单项
    Object.entries(MENU_STRUCTURE).forEach(([key, category]) => {
      const item = document.createElement('div');
      item.className = 'ai-helper-menu-item';
      item.innerHTML = `
        <span class="ai-helper-menu-icon">${ICONS[category.icon] || ''}</span>
        <span class="ai-helper-menu-label">${category.label}</span>
        ${category.children ? '<span class="ai-helper-menu-arrow">' + ICONS.arrow + '</span>' : ''}
      `;

      item.onmouseenter = () => {
        if (category.children) {
          showSubmenu(item, key, category.children, position);
        } else {
          hideSubmenu();
        }
      };

      item.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!category.children) {
          // 直接打开对话（提问）
          UIState.removeMenu();
          openChatWindow(position, text);
        }
      };

      menu.appendChild(item);
    });

    document.body.appendChild(menu);
    UIState.menu = menu;

    // 调整位置
    adjustElementPosition(menu, position);
  }

  /**
   * 显示二级菜单
   */
  function showSubmenu(parentItem, categoryKey, children, menuPosition) {
    hideSubmenu();

    const submenu = document.createElement('div');
    submenu.className = 'ai-helper-menu ai-helper-menu-secondary';

    const parentRect = parentItem.getBoundingClientRect();
    submenu.style.left = `${parentRect.right + 4}px`;
    submenu.style.top = `${parentRect.top}px`;

    Object.entries(children).forEach(([opKey, op]) => {
      const item = document.createElement('div');
      item.className = 'ai-helper-submenu-item';

      // 检查是否有三级菜单
      if (op.children) {
        item.innerHTML = `${op.label} <span class="ai-helper-menu-arrow">${ICONS.arrow}</span>`;
        item.style.display = 'flex';
        item.style.justifyContent = 'space-between';
        item.style.alignItems = 'center';

        item.onmouseenter = () => {
          showThirdMenu(item, categoryKey, opKey, op.children, menuPosition);
        };
      } else {
        item.textContent = op.label;

        item.onmouseenter = () => {
          hideThirdMenu();
        };

        item.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          handleOperation(categoryKey, opKey, UIState.selectedText, menuPosition);
        };
      }

      submenu.appendChild(item);
    });

    document.body.appendChild(submenu);
    UIState.submenu = submenu;

    // 调整位置防止超出屏幕
    const rect = submenu.getBoundingClientRect();
    if (rect.right > window.innerWidth) {
      submenu.style.left = `${parentRect.left - rect.width - 4}px`;
    }
    if (rect.bottom > window.innerHeight) {
      submenu.style.top = `${window.innerHeight - rect.height - 10}px`;
    }
  }

  /**
   * 显示三级菜单
   */
  function showThirdMenu(parentItem, categoryKey, subKey, children, menuPosition) {
    hideThirdMenu();

    const thirdMenu = document.createElement('div');
    thirdMenu.className = 'ai-helper-menu ai-helper-menu-third';

    const parentRect = parentItem.getBoundingClientRect();
    thirdMenu.style.left = `${parentRect.right + 4}px`;
    thirdMenu.style.top = `${parentRect.top}px`;

    Object.entries(children).forEach(([opKey, op]) => {
      const item = document.createElement('div');
      item.className = 'ai-helper-submenu-item';
      item.textContent = op.label;

      item.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        handleSceneOperation(categoryKey, subKey, opKey, UIState.selectedText, menuPosition);
      };

      thirdMenu.appendChild(item);
    });

    document.body.appendChild(thirdMenu);
    UIState.thirdMenu = thirdMenu;

    // 调整位置防止超出屏幕
    const rect = thirdMenu.getBoundingClientRect();
    if (rect.right > window.innerWidth) {
      thirdMenu.style.left = `${parentRect.left - rect.width - 4}px`;
    }
    if (rect.bottom > window.innerHeight) {
      thirdMenu.style.top = `${window.innerHeight - rect.height - 10}px`;
    }
  }

  function hideThirdMenu() {
    if (UIState.thirdMenu) {
      UIState.thirdMenu.remove();
      UIState.thirdMenu = null;
    }
  }

  function hideSubmenu() {
    hideThirdMenu();
    if (UIState.submenu) {
      UIState.submenu.remove();
      UIState.submenu = null;
    }
  }

  /**
   * 创建结果窗口（可拖动，支持追问）
   */
  function createResultWindow(position, title, originalText = '', operationType = '') {
    UIState.removeResult();

    const div = document.createElement('div');
    div.className = 'ai-helper-result';
    div.style.left = `${position.x}px`;
    div.style.top = `${position.y}px`;
    div.style.transform = 'translateX(-50%)';
    div.innerHTML = `
      <div class="ai-helper-result-header">
        <span class="ai-helper-result-title">${title}</span>
        <button class="ai-helper-close-btn">${ICONS.close}</button>
      </div>
      <div class="ai-helper-result-content">
        <div class="ai-helper-loading">
          <div class="ai-helper-spinner"></div>
          <span>处理中...</span>
        </div>
      </div>
      <div class="ai-helper-result-footer" style="display:none;">
        <input type="text" class="ai-helper-refine-input" placeholder="换一个 / 简短点 / 正式些...">
        <button class="ai-helper-refine-btn">${ICONS.send} 发送</button>
      </div>
    `;

    div.querySelector('.ai-helper-close-btn').onclick = () => UIState.removeResult();

    // 保存上下文用于追问
    div._context = {
      originalText,
      operationType,
      lastResult: ''
    };

    document.body.appendChild(div);
    UIState.result = div;

    // 使窗口可拖动
    makeDraggable(div, div.querySelector('.ai-helper-result-header'));

    setTimeout(() => adjustElementPosition(div, position), 0);
    return div;
  }

  /**
   * 显示结果并启用追问功能
   */
  function showResultWithRefine(resultDiv, result, originalText = '', showDiff = false) {
    const contentDiv = resultDiv.querySelector('.ai-helper-result-content');
    const footerDiv = resultDiv.querySelector('.ai-helper-result-footer');

    // 显示差异对比或纯结果
    if (showDiff && originalText) {
      const diffHtml = diffText(originalText, result);
      contentDiv.innerHTML = `
        <div class="ai-helper-view-toggle">
          <button class="ai-helper-view-btn active" data-view="diff">对比</button>
          <button class="ai-helper-view-btn" data-view="result">结果</button>
        </div>
        <div class="ai-helper-result-text ai-helper-diff-view">${diffHtml}</div>
        <div class="ai-helper-result-text ai-helper-plain-view" style="display:none;">${escapeHtml(result)}</div>
      `;

      const btns = contentDiv.querySelectorAll('.ai-helper-view-btn');
      const diffView = contentDiv.querySelector('.ai-helper-diff-view');
      const plainView = contentDiv.querySelector('.ai-helper-plain-view');

      btns.forEach(btn => {
        btn.onclick = () => {
          btns.forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          if (btn.dataset.view === 'diff') {
            diffView.style.display = 'block';
            plainView.style.display = 'none';
          } else {
            diffView.style.display = 'none';
            plainView.style.display = 'block';
          }
        };
      });
    } else {
      contentDiv.innerHTML = `<div class="ai-helper-result-text">${escapeHtml(result)}</div>`;
    }

    // 保存结果用于追问
    resultDiv._context.lastResult = result;

    // 显示追问输入框
    footerDiv.style.display = 'flex';

    const input = footerDiv.querySelector('.ai-helper-refine-input');
    const btn = footerDiv.querySelector('.ai-helper-refine-btn');

    const handleRefine = async () => {
      const requirement = input.value.trim() || '换一个';
      input.value = '';

      const ctx = resultDiv._context;

      // 显示加载状态
      contentDiv.innerHTML = '<div class="ai-helper-result-text ai-helper-streaming"></div>';
      const newTextDiv = contentDiv.querySelector('.ai-helper-result-text');
      footerDiv.style.display = 'none';

      try {
        const prompt = `原文：${ctx.originalText}\n\n上次${ctx.operationType}的结果：${ctx.lastResult}\n\n用户要求：${requirement}\n\n请根据用户要求重新${ctx.operationType}，直接返回结果，不要任何解释。`;

        const newResult = await callAIStream([{ role: 'user', content: prompt }], (chunk, fullText) => {
          newTextDiv.textContent = fullText;
          contentDiv.scrollTop = contentDiv.scrollHeight;
        });

        newTextDiv.classList.remove('ai-helper-streaming');
        ctx.lastResult = newResult;

        await copyToClipboard(newResult);
        showToast('已复制，Cmd+V 粘贴', 'success');
        saveHistory(ctx.operationType, ctx.originalText, newResult);

        // 追问后也显示差异对比
        showResultWithRefine(resultDiv, newResult, ctx.originalText, showDiff);
      } catch (error) {
        contentDiv.innerHTML = `<div class="ai-helper-error">错误: ${error.message}</div>`;
        footerDiv.style.display = 'flex';
      }
    };

    btn.onclick = handleRefine;
    input.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleRefine();
      }
    };
  }

  /**
   * 打开对话窗口
   */
  function openChatWindow(position, contextText) {
    UIState.removeMenu();
    UIState.removeResult();
    UIState.removeChat();

    UIState.chatHistory = [];
    if (contextText) {
      UIState.chatHistory.push({
        role: 'system',
        content: `用户选中的文本内容是：\n\n${contextText}\n\n请基于这段内容回答用户的问题。`
      });
    }

    const chat = document.createElement('div');
    chat.className = 'ai-helper-chat';
    const previewText = contextText ? escapeHtml(contextText.slice(0, CONFIG.CONTEXT_PREVIEW_LIMIT)) + (contextText.length > CONFIG.CONTEXT_PREVIEW_LIMIT ? '...' : '') : '无';
    chat.innerHTML = `
      <div class="ai-helper-chat-header">
        <span>${ICONS.chat} AI 对话</span>
        <button class="ai-helper-close-btn">${ICONS.close}</button>
      </div>
      <div class="ai-helper-chat-context">
        <div class="context-label">选中内容</div>
        <div class="context-text">${previewText}</div>
      </div>
      <div class="ai-helper-chat-messages"></div>
      <div class="ai-helper-chat-input-area">
        <input type="text" class="ai-helper-chat-input" placeholder="输入问题，按回车发送...">
        <button class="ai-helper-chat-send">${ICONS.send} 发送</button>
      </div>
    `;

    chat.querySelector('.ai-helper-close-btn').onclick = () => UIState.removeChat();

    const input = chat.querySelector('.ai-helper-chat-input');
    const sendBtn = chat.querySelector('.ai-helper-chat-send');
    const messagesDiv = chat.querySelector('.ai-helper-chat-messages');

    const sendMessage = async () => {
      const question = input.value.trim();
      if (!question) return;

      input.value = '';
      addChatMessage(messagesDiv, 'user', question);
      UIState.chatHistory.push({ role: 'user', content: question });

      const loadingDiv = addChatMessage(
        messagesDiv,
        'assistant',
        '<div class="ai-helper-loading"><div class="ai-helper-spinner"></div><span>思考中...</span></div>',
        true
      );

      try {
        const result = await callAIStream(UIState.chatHistory, (chunk, fullText) => {
          // 流式更新显示
          loadingDiv.innerHTML = escapeHtml(fullText);
          messagesDiv.scrollTop = messagesDiv.scrollHeight;
        });
        UIState.chatHistory.push({ role: 'assistant', content: result });
        loadingDiv.innerHTML = escapeHtml(result);
        addCopyButtonToMessage(loadingDiv, result);
      } catch (error) {
        loadingDiv.innerHTML = `<span style="color:#ef4444">错误: ${error.message}</span>`;
      }

      messagesDiv.scrollTop = messagesDiv.scrollHeight;
    };

    input.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
      }
    };
    sendBtn.onclick = sendMessage;

    document.body.appendChild(chat);
    UIState.chat = chat;
    makeDraggable(chat, chat.querySelector('.ai-helper-chat-header'));
    input.focus();

    const rect = chat.getBoundingClientRect();
    chat.style.left = `${Math.min(position.x, window.innerWidth - rect.width - 20)}px`;
    chat.style.top = `${Math.min(position.y, window.innerHeight - rect.height - 20)}px`;
  }

  function addChatMessage(container, role, content, isHtml = false) {
    const msg = document.createElement('div');
    msg.className = `ai-helper-chat-msg ${role}`;
    if (isHtml) {
      msg.innerHTML = content;
    } else {
      msg.textContent = content;
    }
    container.appendChild(msg);
    container.scrollTop = container.scrollHeight;
    return msg;
  }

  function addCopyButtonToMessage(msgDiv, text) {
    const btn = document.createElement('button');
    btn.className = 'ai-helper-msg-copy';
    btn.textContent = '复制';
    btn.onclick = async (e) => {
      e.stopPropagation();
      await copyToClipboard(text);
      btn.textContent = '已复制';
      setTimeout(() => btn.textContent = '复制', CONFIG.COPY_FEEDBACK_DELAY);
    };
    msgDiv.appendChild(btn);
  }

  // ==================== 文本差异对比模块 ====================

  /**
   * 简单的文本差异对比算法
   * 返回 HTML 格式的差异显示
   */
  function diffText(oldText, newText) {
    // 智能分词：英文按单词，中文按字符
    const tokenize = (text) => {
      const tokens = [];
      let current = '';
      let isEnglish = false;

      for (const char of text) {
        const isAlpha = /[a-zA-Z]/.test(char);
        const isSpace = /\s/.test(char);

        if (isSpace) {
          if (current) {
            tokens.push(current);
            current = '';
          }
          tokens.push(char);
        } else if (isAlpha) {
          if (!isEnglish && current) {
            tokens.push(current);
            current = '';
          }
          isEnglish = true;
          current += char;
        } else {
          if (isEnglish && current) {
            tokens.push(current);
            current = '';
          }
          isEnglish = false;
          // 中文和标点按字符
          if (current) {
            tokens.push(current);
            current = '';
          }
          tokens.push(char);
        }
      }
      if (current) tokens.push(current);
      return tokens;
    };

    const oldTokens = tokenize(oldText);
    const newTokens = tokenize(newText);

    // 使用最长公共子序列算法
    const lcs = getLCS(oldTokens, newTokens);

    let result = '';
    let oldIdx = 0;
    let newIdx = 0;
    let lcsIdx = 0;

    while (oldIdx < oldTokens.length || newIdx < newTokens.length) {
      if (lcsIdx < lcs.length && oldIdx < oldTokens.length && newIdx < newTokens.length &&
          oldTokens[oldIdx] === lcs[lcsIdx] && newTokens[newIdx] === lcs[lcsIdx]) {
        // 相同 token
        result += escapeHtml(oldTokens[oldIdx]);
        oldIdx++;
        newIdx++;
        lcsIdx++;
      } else {
        // 收集连续的删除和新增
        let deleted = '';
        let added = '';

        while (oldIdx < oldTokens.length && (lcsIdx >= lcs.length || oldTokens[oldIdx] !== lcs[lcsIdx])) {
          deleted += oldTokens[oldIdx];
          oldIdx++;
        }

        while (newIdx < newTokens.length && (lcsIdx >= lcs.length || newTokens[newIdx] !== lcs[lcsIdx])) {
          added += newTokens[newIdx];
          newIdx++;
        }

        if (deleted.trim() && added.trim()) {
          // 同时有删除和新增，显示替换格式
          result += `<span class="ai-diff-del">${escapeHtml(deleted)}</span><span class="ai-diff-arrow">→</span><span class="ai-diff-add">${escapeHtml(added)}</span>`;
        } else if (deleted.trim()) {
          result += `<span class="ai-diff-del">${escapeHtml(deleted)}</span>`;
        } else if (deleted) {
          result += escapeHtml(deleted);
        } else if (added.trim()) {
          result += `<span class="ai-diff-add">${escapeHtml(added)}</span>`;
        } else if (added) {
          result += escapeHtml(added);
        }
      }
    }

    return result;
  }

  /**
   * 获取最长公共子序列
   */
  function getLCS(arr1, arr2) {
    const m = arr1.length;
    const n = arr2.length;
    const dp = Array(m + 1).fill(null).map(() => Array(n + 1).fill(0));

    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        if (arr1[i - 1] === arr2[j - 1]) {
          dp[i][j] = dp[i - 1][j - 1] + 1;
        } else {
          dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
        }
      }
    }

    // 回溯获取 LCS
    const lcs = [];
    let i = m, j = n;
    while (i > 0 && j > 0) {
      if (arr1[i - 1] === arr2[j - 1]) {
        lcs.unshift(arr1[i - 1]);
        i--;
        j--;
      } else if (dp[i - 1][j] > dp[i][j - 1]) {
        i--;
      } else {
        j--;
      }
    }

    return lcs;
  }

  // ==================== AI API 模块 ====================

  /**
   * 流式调用 AI（打字机效果，带重试机制）
   * @param {Array} messages - 消息数组
   * @param {Function} onChunk - 每次收到内容时的回调 (chunk, fullText) => void
   * @param {Object} options - 可选配置 { timeout, retries }
   * @returns {Promise<string>} - 完整结果
   */
  async function callAIStream(messages, onChunk, options = {}) {
    const { timeout = CONFIG.API_TIMEOUT, retries = CONFIG.API_RETRY_COUNT } = options;

    if (!hasAIConfig()) {
      showAIConfigPrompt();
      throw new Error('请先配置 AI 接口');
    }

    const payload = {
      model: userConfig.apiModel,
      messages: messages.map(m => ({
        role: m.role === 'system' ? 'system' : m.role,
        content: m.content
      })),
      temperature: Number(userConfig.apiTemperature ?? defaults.apiTemperature),
      max_tokens: CONFIG.DEFAULT_MAX_TOKENS,
      stream: true
    };

    let lastError = null;

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const fullText = await new Promise((resolve, reject) => {
          const port = chrome.runtime.connect({ name: 'docbang-chat' });

          port.onMessage.addListener((message) => {
            if (message?.type === 'chunk') {
              if (onChunk) onChunk(message.content, message.fullText);
              return;
            }

            if (message?.type === 'done') {
              port.disconnect();
              resolve((message.fullText || '').trim());
              return;
            }

            if (message?.type === 'error') {
              port.disconnect();
              reject(new Error(message.error || 'API 调用失败'));
            }
          });

          port.onDisconnect.addListener(() => {
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message));
            }
          });

          port.postMessage({
            type: 'docbang:chat',
            config: userConfig,
            payload,
            timeout
          });
        });

        if (!fullText) throw new Error('模型返回为空');
        return fullText;
      } catch (error) {
        lastError = error;
        if (attempt < retries) {
          await new Promise(resolve => setTimeout(resolve, CONFIG.API_RETRY_DELAY));
        }
      }
    }

    throw lastError || new Error('API 调用失败');
  }

  /**
   * 非流式调用 AI（兼容旧逻辑）
   */
  async function callAI(messages) {
    return callAIStream(messages, null);
  }

  // ==================== 面板工厂模块 ====================

  /**
   * 构建参考文本选项 HTML
   */
  function buildRefOptionsHtml() {
    return references.length > 0
      ? `<option value="">无</option>` + references.map((ref, i) => `<option value="${i}">${escapeHtml(ref.name)}</option>`).join('')
      : `<option value="">无参考文本</option>`;
  }

  /**
   * 创建设置面板（工厂函数）
   * @param {Object} config - 面板配置
   * @param {string} config.title - 面板标题
   * @param {string} config.icon - 图标
   * @param {string} config.submitText - 提交按钮文字
   * @param {string} config.bodyHtml - 面板主体额外 HTML
   * @param {Function} config.onSubmit - 提交回调 (panel) => void
   * @param {Object} position - 位置 {x, y}
   */
  function createSettingsPanel(config, position) {
    const refOptions = buildRefOptionsHtml();

    const panel = document.createElement('div');
    panel.className = 'ai-helper-settings-panel';
    panel.style.left = `${position.x}px`;
    panel.style.top = `${position.y}px`;
    panel.style.transform = 'translateX(-50%)';

    panel.innerHTML = `
      <div class="ai-helper-panel-header">
        <span>${config.icon} ${config.title}</span>
        <button class="ai-helper-close-btn">${ICONS.close}</button>
      </div>
      <div class="ai-helper-panel-body">
        ${config.bodyHtml || ''}
        <div class="ai-helper-panel-row">
          <span class="ai-helper-panel-label">参考</span>
          <select class="ai-helper-panel-select" id="refSelect">${refOptions}</select>
        </div>
        <div class="ai-helper-panel-row">
          <span class="ai-helper-panel-label">补充</span>
          <input type="text" class="ai-helper-panel-input" placeholder="其他要求...">
        </div>
      </div>
      <div class="ai-helper-panel-footer">
        <button class="ai-helper-panel-submit">${config.submitText}</button>
      </div>
    `;

    // 关闭按钮
    panel.querySelector('.ai-helper-close-btn').onclick = () => panel.remove();

    // 选项按钮点击（如果有）
    panel.querySelectorAll('.ai-helper-option-btn').forEach(btn => {
      btn.onclick = () => {
        const parent = btn.parentElement;
        parent.querySelectorAll('.ai-helper-option-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
      };
    });

    // 提交按钮
    panel.querySelector('.ai-helper-panel-submit').onclick = () => {
      config.onSubmit(panel);
      panel.remove();
    };

    document.body.appendChild(panel);

    // 使面板可拖动
    makeDraggable(panel, panel.querySelector('.ai-helper-panel-header'));

    // 调整位置
    setTimeout(() => {
      const rect = panel.getBoundingClientRect();
      if (rect.right > window.innerWidth) {
        panel.style.left = `${window.innerWidth - rect.width - 10}px`;
        panel.style.transform = 'none';
      }
      if (rect.bottom > window.innerHeight) {
        panel.style.top = `${window.innerHeight - rect.height - 10}px`;
      }
    }, 0);

    return panel;
  }

  /**
   * 从面板获取参考文本和补充要求
   */
  function getPanelBaseSettings(panel) {
    const refIndex = panel.querySelector('#refSelect').value;
    const refText = refIndex !== '' ? references[parseInt(refIndex)]?.content : '';
    const extra = panel.querySelector('.ai-helper-panel-input').value.trim();
    return { refText, extra };
  }

  // ==================== 操作处理模块 ====================

  // 支持追问的操作类型
  const REFINABLE_CATEGORIES = ['write', 'optimize', 'understand'];

  // 支持差异对比的操作（修改原文类）
  const DIFF_OPERATIONS = ['enhance', 'simplify', 'proofread'];

  // 需要显示设置面板的操作
  const PANEL_OPERATIONS = ['enhance'];

  /**
   * 处理 AI 操作（流式输出版）
   */
  async function handleOperation(category, opKey, text, position) {
    UIState.removeMenu();

    // 润色、改写显示设置面板
    if (PANEL_OPERATIONS.includes(opKey)) {
      showSettingsPanel(category, opKey, text, position);
      return;
    }

    const categoryData = MENU_STRUCTURE[category];
    const opData = categoryData.children[opKey];
    const title = `${ICONS[categoryData.icon] || ''} ${opData.label}`;
    const canRefine = REFINABLE_CATEGORIES.includes(category);
    const showDiff = DIFF_OPERATIONS.includes(opKey);

    const resultDiv = createResultWindow(position, title, text, opData.label);
    const contentDiv = resultDiv.querySelector('.ai-helper-result-content');

    // 创建流式显示容器
    contentDiv.innerHTML = '<div class="ai-helper-result-text ai-helper-streaming"></div>';
    const textDiv = contentDiv.querySelector('.ai-helper-result-text');

    try {
      const result = await callAIStream([{
        role: 'user',
        content: opData.prompt(text)
      }], (chunk, fullText) => {
        // 流式更新显示
        textDiv.textContent = fullText;
        contentDiv.scrollTop = contentDiv.scrollHeight;
      });

      // 完成后移除流式标记
      textDiv.classList.remove('ai-helper-streaming');

      await smartCopyAndNotify(result);

      // 保存历史记录
      saveHistory(opData.label, text, result);

      // 启用追问功能（带差异对比）
      if (canRefine) {
        showResultWithRefine(resultDiv, result, text, showDiff);
      }
    } catch (error) {
      contentDiv.innerHTML =
        `<div class="ai-helper-error">错误: ${error.message}</div>`;
    }
  }

  /**
   * 显示设置面板（文本优化）
   */
  function showSettingsPanel(category, opKey, text, position) {
    const optimizeOptionsHtml = `
      <div class="ai-helper-panel-row">
        <span class="ai-helper-panel-label">程度</span>
        <div class="ai-helper-panel-options" data-type="degree">
          <button class="ai-helper-option-btn" data-value="轻微润色">轻微润色</button>
          <button class="ai-helper-option-btn active" data-value="中度改写">中度改写</button>
          <button class="ai-helper-option-btn" data-value="大幅重写">大幅重写</button>
        </div>
      </div>
      <div class="ai-helper-panel-row">
        <span class="ai-helper-panel-label">语气</span>
        <div class="ai-helper-panel-options" data-type="tone">
          <button class="ai-helper-option-btn" data-value="正式">正式</button>
          <button class="ai-helper-option-btn" data-value="轻松">轻松</button>
          <button class="ai-helper-option-btn" data-value="专业">专业</button>
          <button class="ai-helper-option-btn" data-value="友好">友好</button>
        </div>
      </div>
      <div class="ai-helper-panel-row">
        <span class="ai-helper-panel-label">长度</span>
        <div class="ai-helper-panel-options" data-type="length">
          <button class="ai-helper-option-btn" data-value="50字">50字</button>
          <button class="ai-helper-option-btn" data-value="100字">100字</button>
          <button class="ai-helper-option-btn" data-value="200字">200字</button>
          <button class="ai-helper-option-btn active" data-value="不限">不限</button>
        </div>
      </div>
    `;

    createSettingsPanel({
      title: '文本优化',
      icon: ICONS.optimize,
      submitText: '开始优化',
      bodyHtml: optimizeOptionsHtml,
      onSubmit: (panel) => {
        const degree = panel.querySelector('[data-type="degree"] .active')?.dataset.value || '中度改写';
        const tone = panel.querySelector('[data-type="tone"] .active')?.dataset.value || '';
        const length = panel.querySelector('[data-type="length"] .active')?.dataset.value || '';
        const { refText, extra } = getPanelBaseSettings(panel);
        executeWithSettings(category, opKey, text, position, { degree, tone, length, refText, extra });
      }
    }, position);
  }

  /**
   * 带设置执行操作
   */
  async function executeWithSettings(category, opKey, text, position, settings) {
    const title = `${ICONS.optimize} 文本优化`;

    // 构建 prompt
    let prompt = '';
    if (settings.degree === '轻微润色') {
      prompt = `对以下内容进行轻微润色，只修改错别字、标点和不通顺的地方，尽量保持原文`;
    } else if (settings.degree === '大幅重写') {
      prompt = `对以下内容进行大幅重写，保留核心意思但完全重新组织语言和结构`;
    } else {
      prompt = `对以下内容进行中度改写，优化表达方式，可以调整句式`;
    }

    if (settings.tone) prompt += `，语气要${settings.tone}`;
    if (settings.length && settings.length !== '不限') prompt += `，控制在${settings.length}以内`;
    if (settings.refText) prompt += `，请完全参考以下范文的风格和格式：\n\n【参考范文】\n${settings.refText}\n\n【待优化内容】`;
    if (settings.extra) prompt += `，${settings.extra}`;
    prompt += `，直接返回结果，不要任何解释：\n\n${text}`;

    const resultDiv = createResultWindow(position, title, text, '文本优化');
    const contentDiv = resultDiv.querySelector('.ai-helper-result-content');

    contentDiv.innerHTML = '<div class="ai-helper-result-text ai-helper-streaming"></div>';
    const textDiv = contentDiv.querySelector('.ai-helper-result-text');

    try {
      const result = await callAIStream([{ role: 'user', content: prompt }], (chunk, fullText) => {
        textDiv.textContent = fullText;
        contentDiv.scrollTop = contentDiv.scrollHeight;
      });

      textDiv.classList.remove('ai-helper-streaming');

      await smartCopyAndNotify(result);
      saveHistory('文本优化', text, result);

      // 显示差异对比 + 追问
      showResultWithRefine(resultDiv, result, text, true);
    } catch (error) {
      contentDiv.innerHTML =
        `<div class="ai-helper-error">错误: ${error.message}</div>`;
    }
  }

  /**
   * 处理场景操作（三级菜单）
   */
  async function handleSceneOperation(categoryKey, subKey, opKey, text, position) {
    UIState.removeMenu();

    const sceneData = MENU_STRUCTURE[categoryKey].children[subKey].children[opKey];

    // 显示场景设置面板
    showSceneSettingsPanel(sceneData, text, position);
  }

  /**
   * 显示场景设置面板
   */
  function showSceneSettingsPanel(sceneData, text, position) {
    createSettingsPanel({
      title: sceneData.label,
      icon: ICONS.scene,
      submitText: '开始生成',
      bodyHtml: '',
      onSubmit: (panel) => {
        const { refText, extra } = getPanelBaseSettings(panel);
        executeSceneWithSettings(sceneData, text, position, { refText, extra });
      }
    }, position);
  }

  /**
   * 带设置执行场景操作
   */
  async function executeSceneWithSettings(sceneData, text, position, settings) {
    const title = `${ICONS.scene} ${sceneData.label}`;

    // 构建 prompt
    let prompt = sceneData.prompt(text);
    if (settings.refText) {
      prompt = prompt.replace('直接返回结果', `请完全参考以下范文的风格和格式：\n\n【参考范文】\n${settings.refText}\n\n直接返回结果`);
    }
    if (settings.extra) {
      prompt = prompt.replace('直接返回结果', `${settings.extra}，直接返回结果`);
    }

    const resultDiv = createResultWindow(position, title, text, sceneData.label);
    const contentDiv = resultDiv.querySelector('.ai-helper-result-content');

    contentDiv.innerHTML = '<div class="ai-helper-result-text ai-helper-streaming"></div>';
    const textDiv = contentDiv.querySelector('.ai-helper-result-text');

    try {
      const result = await callAIStream([{
        role: 'user',
        content: prompt
      }], (chunk, fullText) => {
        textDiv.textContent = fullText;
        contentDiv.scrollTop = contentDiv.scrollHeight;
      });

      textDiv.classList.remove('ai-helper-streaming');

      await smartCopyAndNotify(result);
      saveHistory(sceneData.label, text, result);

      // 场景操作也支持追问
      showResultWithRefine(resultDiv, result, text, false);
    } catch (error) {
      contentDiv.innerHTML =
        `<div class="ai-helper-error">错误: ${error.message}</div>`;
    }
  }

  /**
   * 处理智能指令
   */
  async function handleSmartCommand(cmd, content, position) {
    UIState.removeMenu();

    // 提问模式
    if (cmd.category === 'chat') {
      openChatWindow(position, content);
      return;
    }

    // 自由写作模式（流式输出）
    if (cmd.category === 'free') {
      const resultDiv = createResultWindow(position, `${ICONS.write} AI 写作`, content, 'AI 写作');
      const contentDiv = resultDiv.querySelector('.ai-helper-result-content');
      contentDiv.innerHTML = '<div class="ai-helper-result-text ai-helper-streaming"></div>';
      const textDiv = contentDiv.querySelector('.ai-helper-result-text');

      try {
        const result = await callAIStream([{ role: 'user', content: content }], (chunk, fullText) => {
          textDiv.textContent = fullText;
          contentDiv.scrollTop = contentDiv.scrollHeight;
        });
        textDiv.classList.remove('ai-helper-streaming');
        await smartCopyAndNotify(result);
        saveHistory('AI 写作', content, result);
        showResultWithRefine(resultDiv, result);
      } catch (error) {
        contentDiv.innerHTML =
          `<div class="ai-helper-error">错误: ${error.message}</div>`;
      }
      return;
    }

    // 常规操作
    handleOperation(cmd.category, cmd.op, content, position);
  }

  // ==================== 事件处理模块 ====================

  // 记录用户最近一次 Cmd+C 的时间和内容
  let lastCopyTime = 0;
  let lastCopyText = '';

  /**
   * 监听用户的 Cmd+C 操作
   */
  function setupCopyListener() {
    document.addEventListener('copy', async () => {
      lastCopyTime = Date.now();
      // 延迟读取，等剪贴板更新
      setTimeout(async () => {
        lastCopyText = await getClipboardText();

        // Cmd+C 后自动弹出菜单
        if (lastCopyText && lastCopyText.length > 0) {
          UIState.lastFocusedElement = document.activeElement;
          UIState.triggerSource = isCanvasDocument() ? 'canvas' : 'normal';

          const position = {
            x: UIState.lastMousePosition.x,
            y: UIState.lastMousePosition.y + 10
          };

          // 检查是否是智能指令
          const cmd = parseCommand(lastCopyText);
          if (cmd && cmd.content) {
            handleSmartCommand(cmd, cmd.content, position);
          } else {
            createMenu(position, lastCopyText);
          }
        }
      }, CONFIG.CLIPBOARD_READ_DELAY);
    }, true);
  }

  /**
   * 检测是否是企微文档
   */
  function isWeComDocument() {
    const url = window.location.href;
    return url.includes('docs.qq.com') || url.includes('doc.weixin.qq.com');
  }

  /**
   * 获取选中文本（支持表格跨单元格选择）
   */
  function getSelectedText() {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return null;

    // 方法1：尝试从选中的所有 Range 获取完整内容
    let text = '';

    for (let i = 0; i < selection.rangeCount; i++) {
      const range = selection.getRangeAt(i);
      const fragment = range.cloneContents();

      // 创建临时容器
      const temp = document.createElement('div');
      temp.appendChild(fragment);

      // 处理标准表格
      temp.querySelectorAll('td, th').forEach(cell => {
        cell.insertAdjacentText('afterend', '\t');
      });
      temp.querySelectorAll('tr').forEach(row => {
        row.insertAdjacentText('afterend', '\n');
      });

      // 处理飞书/企微/钉钉的 div 表格结构
      // 通常每个单元格是一个 div，行也是 div
      temp.querySelectorAll('[data-cell], [class*="cell"], [class*="Cell"]').forEach(cell => {
        cell.insertAdjacentText('afterend', '\t');
      });
      temp.querySelectorAll('[data-row], [class*="row"], [class*="Row"]').forEach(row => {
        row.insertAdjacentText('afterend', '\n');
      });

      text += temp.textContent || temp.innerText || '';
    }

    text = text.trim().replace(/\t+/g, '\t').replace(/\n+/g, '\n');
    if (text) return text;

    // 方法2：回退到 toString()
    const simpleText = selection.toString().trim();
    if (simpleText) return simpleText;

    return null;
  }

  async function triggerAIHelper() {
    if (!userConfig.enabled) return;

    // 记录触发前的焦点元素（用于自动粘贴）
    UIState.lastFocusedElement = document.activeElement;
    UIState.triggerSource = isCanvasDocument() ? 'canvas' : 'normal';

    // 优先用 Selection API
    let text = getSelectedText();

    // 如果 Selection 拿不到完整内容，检查剪贴板
    if (!text || text.length < 5) {
      const now = Date.now();
      // 用户在检测窗口内按过 Cmd+C，优先用剪贴板内容
      if (lastCopyTime > 0 && now - lastCopyTime < CONFIG.COPY_DETECT_WINDOW && lastCopyText) {
        // 如果剪贴板内容比选中内容长，用剪贴板的
        if (!text || lastCopyText.length > text.length) {
          text = lastCopyText;
        }
      }
    }

    // 企微文档特殊处理：如果还是没有文本，尝试读取剪贴板
    if (!text && isWeComDocument()) {
      text = await getClipboardText();
      if (text) {
        lastCopyText = text;
        lastCopyTime = Date.now();
      }
    }

    // 企微文档：如果还是没有，提示用户先复制
    if (!text) {
      if (isWeComDocument()) {
        showToast('请先 Cmd+C 复制选中内容，再双击 Cmd', 'error');
      } else {
        showToast('请先选中文字', 'error');
      }
      return;
    }

    const position = {
      x: UIState.lastMousePosition.x,
      y: UIState.lastMousePosition.y + 10
    };

    const cmd = parseCommand(text);
    if (cmd && cmd.content) {
      handleSmartCommand(cmd, cmd.content, position);
    } else {
      createMenu(position, text);
    }

    // 清除记录，防止重复使用
    lastCopyTime = 0;
    lastCopyText = '';
  }

  // ==================== 事件监听模块 ====================

  let lastCmdTime = 0;
  let cmdCount = 0;
  let pendingAutoCopy = false;  // 标记是否需要自动复制

  // 节流的鼠标移动处理
  const throttledMouseMove = throttle((e) => {
    UIState.lastMousePosition = { x: e.pageX, y: e.pageY };
  });

  /**
   * 检测是否在 Canvas 文档中（飞书/企微/钉钉）
   */
  function isCanvasDocument() {
    const url = window.location.href;
    return url.includes('feishu.cn') ||
           url.includes('larksuite.com') ||
           url.includes('docs.qq.com') ||
           url.includes('dingtalk.com') ||
           url.includes('yuque.com') ||
           document.querySelector('canvas[data-editor]') !== null ||
           document.querySelector('.suite-editor-canvas') !== null;
  }

  /**
   * 尝试自动复制选中内容
   * 在 Canvas 文档中，用户按第一下 Cmd 时触发
   */
  function tryAutoCopy() {
    try {
      // 尝试执行复制命令
      const success = document.execCommand('copy');
      if (success) {
        console.log('AI划词助手: 自动复制成功');
        return true;
      }
    } catch (e) {
      console.warn('AI划词助手: 自动复制失败', e);
    }
    return false;
  }

  /**
   * 尝试自动粘贴结果
   * 需要焦点在可编辑区域
   */
  function tryAutoPaste() {
    try {
      const activeEl = document.activeElement;
      const isEditable = activeEl && (
        activeEl.isContentEditable ||
        activeEl.tagName === 'INPUT' ||
        activeEl.tagName === 'TEXTAREA' ||
        activeEl.closest('[contenteditable="true"]')
      );

      if (isEditable) {
        document.execCommand('paste');
        return true;
      }

      // 尝试恢复之前的焦点元素并粘贴
      if (UIState.lastFocusedElement && UIState.lastFocusedElement !== activeEl) {
        UIState.lastFocusedElement.focus();
        setTimeout(() => {
          document.execCommand('paste');
        }, CONFIG.AUTO_PASTE_DELAY);
        return true;
      }
    } catch (e) {
      console.warn('AI划词助手: 自动粘贴失败', e);
    }
    return false;
  }

  /**
   * 智能复制并提示（根据来源决定提示语）
   */
  async function smartCopyAndNotify(result) {
    await copyToClipboard(result);

    // Canvas 文档提示按 Cmd+V，普通网页提示已复制
    if (UIState.triggerSource === 'canvas') {
      showToast('已复制，按 Cmd+V 粘贴', 'success');
    } else {
      showToast('已复制到剪贴板', 'success');
    }
  }

  function initEventListeners() {
    // 跟踪鼠标位置（带节流）
    document.addEventListener('mousemove', throttledMouseMove, true);

    // 点击空白处时移除浮动按钮
    document.addEventListener('mouseup', (e) => {
      // 忽略点击在菜单/按钮上
      if (e.target.closest('.ai-helper-menu') ||
          e.target.closest('.ai-helper-float-btn') ||
          e.target.closest('.ai-helper-result') ||
          e.target.closest('.ai-helper-chat')) {
        return;
      }

      // 不再划词弹出 BANG，仅通过 Cmd+C 触发
      setTimeout(() => {
        const selection = window.getSelection();
        const text = selection && selection.toString().trim();
        if (!text || text.length === 0) {
          UIState.removeFloatBtn();
        }
      }, CONFIG.SELECTION_CHECK_DELAY);
    }, true);

    // 智能 Cmd 检测：单击自动复制，双击触发助手
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Meta' || e.key === 'Control') {
        const now = Date.now();

        if (now - lastCmdTime < CONFIG.DOUBLE_CMD_INTERVAL) {
          // 双击 Cmd - 触发助手
          cmdCount++;
          if (cmdCount >= 2) {
            cmdCount = 0;
            pendingAutoCopy = false;
            UIState.removeFloatBtn();
            triggerAIHelper();
          }
        } else {
          // 第一次按 Cmd
          cmdCount = 1;

          // 在 Canvas 文档中，第一次按 Cmd 时自动复制
          if (isCanvasDocument()) {
            pendingAutoCopy = true;
            tryAutoCopy();

            // 延迟读取剪贴板
            setTimeout(async () => {
              if (pendingAutoCopy) {
                lastCopyText = await getClipboardText();
                lastCopyTime = Date.now();
              }
            }, CONFIG.CLIPBOARD_READ_DELAY);
          }
        }
        lastCmdTime = now;
      }
    }, true);

    // 点击外部关闭菜单
    document.addEventListener('mousedown', (e) => {
      const isClickInside = e.target.closest('.ai-helper-menu') ||
                           e.target.closest('.ai-helper-result') ||
                           e.target.closest('.ai-helper-chat') ||
                           e.target.closest('.ai-helper-float-btn');
      if (!isClickInside) {
        UIState.removeMenu();
        UIState.removeFloatBtn();
      }
    }, true);

    // 鼠标离开菜单区域时隐藏二级菜单
    document.addEventListener('mouseover', (e) => {
      if (UIState.menu && UIState.submenu) {
        const isInMenu = e.target.closest('.ai-helper-menu');
        if (!isInMenu) {
          hideSubmenu();
        }
      }
    }, true);

    // Escape 关闭
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        UIState.removeMenu();
        UIState.removeResult();
        UIState.removeChat();
      }
    }, true);
  }

  // ==================== 初始化模块 ====================

  function init() {
    loadConfig();
    watchConfigChanges();
    setupCopyListener();
    initEventListeners();

    console.log('Docbang 已加载');
    console.log('使用: 选中文字 → 双击Cmd → 选择分类 → 选择操作');
    console.log('首次使用请先在插件弹窗中配置 OpenAI 兼容接口');
    console.log('指令: /续写 /补充 /改写 /润色 /精简 /查错 /分段 /列表 /表格 /翻译 /问 /写');
  }

  init();

})();
