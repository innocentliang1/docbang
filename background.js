function fetchWithTimeout(url, options, timeout = 30000) {
  return Promise.race([
    fetch(url, options),
    new Promise((_, reject) => setTimeout(() => reject(new Error('请求超时')), timeout))
  ]);
}

function extractTextFromJson(data) {
  return data?.choices?.[0]?.message?.content || data?.output_text || data?.reply || '';
}

async function readStreamedText(response, onChunk) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let fullText = '';
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data: ')) continue;

      const data = trimmed.slice(6);
      if (data === '[DONE]') continue;

      try {
        const json = JSON.parse(data);
        const content = json?.choices?.[0]?.delta?.content || json?.choices?.[0]?.message?.content || '';
        if (!content) continue;
        fullText += content;
        onChunk(content, fullText);
      } catch {
        // ignore malformed stream chunks
      }
    }
  }

  return fullText.trim();
}

async function requestModel(config, payload, timeout) {
  const response = await fetchWithTimeout(
    `${config.apiBaseUrl}${config.apiPath}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey}`
      },
      body: JSON.stringify(payload)
    },
    timeout
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(errorText || `API 请求失败 (${response.status})`);
  }

  const contentType = response.headers.get('content-type') || '';
  return { response, contentType };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== 'docbang:testConnection') return;

  (async () => {
    try {
      const { config } = message;
      const { response, contentType } = await requestModel(
        config,
        {
          model: config.apiModel,
          messages: [{ role: 'user', content: 'Reply with OK.' }],
          temperature: config.apiTemperature,
          max_tokens: 16,
          stream: false
        },
        30000
      );

      if (contentType.includes('application/json')) {
        const data = await response.json().catch(() => ({}));
        sendResponse({ ok: true, data });
        return;
      }

      const text = await response.text();
      sendResponse({ ok: true, data: text });
    } catch (error) {
      sendResponse({ ok: false, error: error.message || '连接失败' });
    }
  })();

  return true;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'docbang-chat') return;

  port.onMessage.addListener(async (message) => {
    if (message?.type !== 'docbang:chat') return;

    try {
      const { config, payload, timeout = 30000 } = message;
      const { response, contentType } = await requestModel(config, payload, timeout);

      if (!response.body || !contentType.includes('text/event-stream')) {
        const data = await response.json().catch(() => ({}));
        const fullText = extractTextFromJson(data);
        if (!fullText) throw new Error('模型返回为空');
        port.postMessage({ type: 'chunk', content: fullText, fullText });
        port.postMessage({ type: 'done', fullText });
        return;
      }

      const fullText = await readStreamedText(response, (content, aggregated) => {
        port.postMessage({ type: 'chunk', content, fullText: aggregated });
      });

      port.postMessage({ type: 'done', fullText });
    } catch (error) {
      port.postMessage({ type: 'error', error: error.message || 'API 调用失败' });
    }
  });
});
