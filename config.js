(function(global) {
  const defaults = {
    apiBaseUrl: 'https://api.openai.com/v1',
    apiPath: '/chat/completions',
    apiModel: 'gpt-4o-mini',
    apiTemperature: 0.7,
    apiKey: ''
  };

  const syncKeys = ['enabled', 'references', 'apiBaseUrl', 'apiPath', 'apiModel', 'apiTemperature'];
  const localKeys = ['apiKey'];

  function normalizeBaseUrl(url) {
    return String(url || '').trim().replace(/\/+$/, '');
  }

  function normalizePath(path) {
    const value = String(path || '').trim();
    if (!value) return defaults.apiPath;
    return value.startsWith('/') ? value : `/${value}`;
  }

  function mergeConfig(config = {}) {
    return {
      ...defaults,
      ...config,
      apiBaseUrl: normalizeBaseUrl(config.apiBaseUrl ?? defaults.apiBaseUrl),
      apiPath: normalizePath(config.apiPath ?? defaults.apiPath),
      apiTemperature: Number(config.apiTemperature ?? defaults.apiTemperature),
      apiKey: String(config.apiKey ?? defaults.apiKey).trim()
    };
  }

  function getEndpoint(config = {}) {
    const merged = mergeConfig(config);
    return `${merged.apiBaseUrl}${merged.apiPath}`;
  }

  global.DocBangConfig = {
    defaults,
    syncKeys,
    localKeys,
    normalizeBaseUrl,
    normalizePath,
    mergeConfig,
    getEndpoint
  };
})(globalThis);
