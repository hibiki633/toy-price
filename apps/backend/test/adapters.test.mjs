import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MockAdapter } from '../dist/adapters/mock.adapter.js';
import { TaobaoAdapter } from '../dist/adapters/taobao.adapter.js';
import { PddAdapter } from '../dist/adapters/pdd.adapter.js';
import { AdaptersService } from '../dist/adapters/adapters.service.js';

function createConfig(values = {}) {
  return {
    get(key) {
      return values[key];
    },
  };
}

describe('platform adapters', () => {
  it('falls back to MockAdapter when Taobao and PDD are not configured', async () => {
    const mock = new MockAdapter();
    const taobao = new TaobaoAdapter(createConfig());
    const pdd = new PddAdapter(createConfig());
    const service = new AdaptersService(taobao, pdd, mock);

    const status = service.getStatus();
    assert.equal(status.length, 2);
    assert.equal(status.every((s) => s.configured === false), true);

    const results = await service.searchAll('自由高达', 2);
    assert.equal(results.length, 2);
    assert.equal(results[0].platform, 'TAOBAO');
    assert.equal(results[1].platform, 'PINDUODUO');
  });

  it('returns empty list for blank keyword in MockAdapter', async () => {
    const mock = new MockAdapter();
    const results = await mock.searchByKeyword('   ');
    assert.deepEqual(results, []);
  });
});
