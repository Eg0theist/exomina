import assert from 'node:assert/strict';
import test from 'node:test';
import { rndExecutor, rndToolDefinitions } from '../desktop/rnd-execution.mjs';
import { UsageHandoffs, HANDOFF_TOOL } from '../desktop/usage-handoffs.mjs';
import { claudeUsage, codexUsage } from '../desktop/usage.mjs';

const models = { claude: 'opus', codex: 'gpt-6.2-sol' };
const briefing = {
  goal: 'Compare the local outputs',
  verified: 'Two matching checksums',
  inProgress: 'Review one optional input',
  nextSteps: 'Inspect the remaining input',
  openDecisions: 'None',
  files: 'synthetic-result.txt',
  checks: 'No installed run',
};

function reading(provider) {
  const reset = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  if (provider === 'claude') {
    return claudeUsage({ rate_limits: { five_hour: { utilization: 85, resets_at: reset } } });
  }
  return codexUsage({ primary: { usedPercent: 85, windowDurationMins: 300, resetsAt: reset } });
}

for (const provider of Object.keys(models)) {
  test(`${provider}: only the run with a save tool receives a usage briefing request`, async () => {
    const model = models[provider];
    const ordinary = { message: { id: 'normal-reply' }, selection: { provider, model } };
    const active = new Map([['normal-chat', ordinary]]);
    const catalog = [HANDOFF_TOOL, { name: 'workspace_read' }];
    const requests = [], notices = [];
    let briefingSaves = 0;
    const usage = reading(provider);
    const handoffs = new UsageHandoffs({
      runs: () => active,
      usage: () => ({ [provider]: usage }),
      enabled: () => true,
      steer: async id => { requests.push(id); return true; },
      save: async () => { briefingSaves++; },
      changed: run => notices.push(run.message.id),
    });
    const store = {
      state: { conversations: [] },
      save: async () => {},
      create(provider) {
        const chat = { id: 'research-chat', provider, messages: [] };
        this.state.conversations.push(chat);
        return chat;
      },
    };
    const execute = rndExecutor({
      store,
      active,
      emit() {},
      activity: () => ({ finish() {} }),
      providers: {
        async run(options) {
          await handoffs.observe();
          await handoffs.observe();
          return {
            text: 'Synthetic research result',
            advertised: options.toolDefinitions.map(tool => tool.name),
            researchHandoffSlots: active.get(options.conversationId).handoffRequests?.size ?? 0,
          };
        },
      },
    });
    const result = await execute({
      id: 'synthetic-research',
      name: 'Research fixture',
      provider,
      model,
      workspace: '.',
      prompt: 'Compare fixtures',
      tools: () => rndToolDefinitions(catalog),
    });

    assert.equal(result.error, undefined);
    assert.deepEqual(result.advertised, ['workspace_read']);
    assert.equal(result.researchHandoffSlots, 0);
    assert.deepEqual(requests, ['normal-chat']);
    assert.deepEqual(notices, ['normal-reply']);
    assert.equal(briefingSaves, 0);

    const saved = await handoffs.record(ordinary, briefing);
    assert.equal(saved.saved, true);
    assert.equal(saved.provider, provider);
    assert.equal(saved.sourceMessageId, 'normal-reply');
    await assert.rejects(handoffs.record(ordinary, briefing), /No handoff/);
    assert.equal(briefingSaves, 1);
    assert.equal(ordinary.message.handoffBriefings.length, 1);
    assert.equal(ordinary.message.handoffBriefings[0].status, 'prepared');
    assert.deepEqual(requests, ['normal-chat']);
    assert.deepEqual(notices, ['normal-reply', 'normal-reply']);
    assert.ok(store.state.conversations[0].messages.every(message => !message.handoffBriefings));
  });
}
