import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('Retail compatibility mode serves the bundled docs over MCP stdio', { timeout: 20_000 }, async () => {
  const manifest = JSON.parse(await readFile(new URL('../data/manifest.json', import.meta.url), 'utf8'));
  const current = manifest.versions.find((entry) => entry.version === manifest.default);
  const client = new Client({ name: 'wow-addon-api-test', version: '1.0.0' }, { capabilities: {} });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['src/cli.mjs', '--channel', 'retail'],
    cwd: process.cwd(),
    stderr: 'pipe',
  });

  try {
    await client.connect(transport);
    const tools = await client.listTools();
    const lookupTool = tools.tools.find((tool) => tool.name === 'lookup_api');
    assert.ok(lookupTool);
    assert.equal(lookupTool.annotations.readOnlyHint, true);
    assert.ok(tools.tools.some((tool) => tool.name === 'search_restrictions'));
    assert.ok(tools.tools.some((tool) => tool.name === 'list_versions'));
    assert.ok(tools.tools.some((tool) => tool.name === 'compare_api'));
    assert.ok(tools.tools.some((tool) => tool.name === 'diff_versions'));
    assert.ok(tools.tools.some((tool) => tool.name === 'get_api_history'));
    assert.ok(tools.tools.some((tool) => tool.name === 'lookup_resource'));
    assert.ok(tools.tools.some((tool) => tool.name === 'search_resources'));
    assert.ok(tools.tools.some((tool) => tool.name === 'lookup_engine_api'));
    assert.ok(tools.tools.some((tool) => tool.name === 'get_migration_guidance'));
    assert.ok(tools.tools.some((tool) => tool.name === 'lookup_runtime_resource'));

    const curated = JSON.parse(await readFile(new URL('../data/curated/engine-apis.json', import.meta.url), 'utf8'));
    const engine = await client.callTool({ name: 'lookup_engine_api', arguments: { name: 'CreateFrame' } });
    assert.equal(JSON.parse(engine.content[0].text.split('\n\n')[1]).available, current.clientVersion === curated.reviewedClientVersion);
    const scenarios = JSON.parse(await readFile(new URL('fixtures/addon-scenarios.json', import.meta.url), 'utf8'));
    for (const scenario of scenarios) {
      for (const call of scenario.calls) {
        const response = await client.callTool({ name: call.name, arguments: call.arguments });
        assert.ok(!response.isError, scenario.task);
        for (const expected of call.contains) assert.ok(response.content[0].text.includes(expected), `${scenario.task}: ${expected}`);
      }
    }

    const result = await client.callTool({
      name: 'lookup_api',
      arguments: { name: 'C_UnitAuras.GetAuraDataByIndex', kind: 'function' },
    });
    const text = result.content.find((item) => item.type === 'text').text;
    assert.equal(text.split('\n')[0], `Dataset: Retail ${current.version} build ${current.build} (${current.clientVersion}; commit ${current.commit})`);
    assert.ok(text.includes(`/blob/${current.commit}/`));
    assert.match(text, /RequiresUnitAuraAccess/);
    assert.match(text, /SecretArguments/);

    const oldResult = await client.callTool({
      name: 'lookup_api',
      arguments: { name: 'AuraContainer', kind: 'widget', version: '12.0.7' },
    });
    const oldText = oldResult.content.find((item) => item.type === 'text').text;
    assert.match(oldText, /Dataset: Retail 12\.0\.7 build 68974/);
    assert.match(oldText, /No matching WoW API entries found/);

    const comparison = await client.callTool({
      name: 'compare_api',
      arguments: { name: 'AuraContainer', kind: 'widget', from_version: '12.0.7', to_version: '12.1.0' },
    });
    const comparisonText = comparison.content.find((item) => item.type === 'text').text;
    assert.match(comparisonText, /Status: added/);

    const page = async (offset) => {
      const response = await client.callTool({
        name: 'diff_versions',
        arguments: { from_version: '12.1.0', to_version: '12.1.7', limit: 100, offset },
      });
      assert.ok(!response.isError);
      return response.content[0].text;
    };
    const first = await page(0);
    assert.match(first, /nextOffset: 100\b/);
    const second = await page(100);
    const entries = (text) => text.split('\n').filter((line) => line.startsWith('- ['));
    assert.equal(new Set([...entries(first), ...entries(second)]).size, 200);

    const resource = await client.callTool({ name: 'lookup_resource', arguments: { query: 'BackdropTemplate', kind: 'template' } });
    const resourceText = resource.content.find((item) => item.type === 'text').text;
    assert.match(resourceText, /BackdropTemplateMixin/);
    assert.match(resourceText, /framexml-declaration/);
    assert.ok(resourceText.includes(`/blob/${current.commit}/`));
    const oldResource = await client.callTool({ name: 'lookup_resource', arguments: { query: 'BackdropTemplate', version: '10.0.0' } });
    if (manifest.versions.find((entry) => entry.version === '10.0.0').resourceCounts) {
      assert.match(oldResource.content[0].text, /Blizzard source inventory/);
    } else {
      assert.match(oldResource.content[0].text, /not collected/);
    }
  } finally {
    await client.close();
  }
});
