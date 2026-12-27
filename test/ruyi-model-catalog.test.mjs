import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRuyiModelCatalog } from '../src/agent-session-model-catalog.mjs';
import { createMobileRpcInvoker } from '../src/remote/rpc-policy.mjs';

const FAKE_MODEL_CONFIG = {
  llmPiAiItem: {
    id: 'llm-pi-ai',
    config: {
      providers: {
        'custom-other': {
          displayName: '如意账号',
          apiKeyEnv: 'SHOULD_NOT_LEAK',
          models: [
            { id: 'gemini-4-argon' },
            { id: 'Qwen3-Embedding-4B' },
            { id: 'deepseek-v4-pro' },
          ],
        },
        aiServer: {
          displayName: '如意',
          models: [
            { id: 'gpt-6.3-astra', name: 'gpt-6.3-astra', reasoningEfforts: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }, defaultReasoningEffort: 'low' },
            { id: 'gemini-4-argon', name: 'gemini-4-argon', reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' }, defaultReasoningEffort: 'low' },
          ],
        },
      },
    },
  },
  defaultModel: { provider: 'aiServer', model: 'deepseek-v4-pro' },
};

test('buildRuyiModelCatalog extracts provider/model ids, filters embeddings and maps effort keys', () => {
  const { models, defaultModelLabel } = buildRuyiModelCatalog({ modelConfig: FAKE_MODEL_CONFIG });
  assert.equal(defaultModelLabel, 'deepseek-v4-pro');
  assert.ok(!models.some(m => /embedding/i.test(m.id)), '嵌入模型应被过滤');
  // aiServer 默认 provider 排在最前
  assert.equal(models[0].id, 'aiServer/gpt-6.3-astra');
  assert.deepEqual(models[0].efforts, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(models[0].defaultEffort, 'low');
  // 同名模型来自不同 provider 时各自独立，id 不冲突
  const gemini = models.filter(m => m.name === 'gemini-4-argon');
  assert.equal(gemini.length, 2);
  assert.equal(new Set(gemini.map(m => m.id)).size, 2);
  assert.equal(gemini.find(m => m.id.startsWith('aiServer/')).description, '如意');
  // 未声明 reasoningEfforts 的模型给保守默认档位且不泄露 provider 配置字段
  const unDeclared = models.find(m => m.id === 'custom-other/gemini-4-argon');
  assert.ok(unDeclared);
  assert.deepEqual(unDeclared.efforts, ['low', 'medium', 'high']);
  assert.ok(!('apiKeyEnv' in unDeclared));
});

test('mwAgentSessionModels forwards agentType through mobile rpc policy and strips extra fields', async () => {
  let received = null;
  const invoke = createMobileRpcInvoker({
    actions: {
      mwAgentSessionModels: async data => { received = data; return { models: [] }; },
    },
  });
  await invoke('mwAgentSessionModels', { agentType: 'ruyi', refresh: false, evilExtra: 1 });
  assert.deepEqual(received, { refresh: false, agentType: 'ruyi' });
});
