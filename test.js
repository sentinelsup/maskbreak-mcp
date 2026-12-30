import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const packageInfo = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

test('registry and client configuration match the release package', () => {
    const manifest = JSON.parse(readFileSync(new URL('./server.json', import.meta.url), 'utf8'));
    const readme = readFileSync(new URL('./README.md', import.meta.url), 'utf8');
    assert.equal(manifest.name, packageInfo.mcpName);
    assert.equal(manifest.version, packageInfo.version);
    assert.equal(manifest.packages[0].version, packageInfo.version);
    assert.equal(manifest.packages[0].identifier, packageInfo.name);
    const config = JSON.parse(readme.split('```json')[1].split('```')[0]);
    const spec = packageInfo.name + '@' + packageInfo.version;
    assert.deepEqual(config.mcpServers.maskbreak.args, ['-y', spec]);
    assert.ok(readme.includes('npx -y ' + spec));
});

// Real stdio MCP exchange, but HTTP stays on a loopback fixture. No live keys.
async function fixture(t, handler) {
    const server = http.createServer(handler);
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL('./index.js', import.meta.url))],
        env: {
            SENTINEL_BASE_URL: `http://127.0.0.1:${server.address().port}/`,
            // Old installations may still have API keys. Public status must never forward them.
            MASKBREAK_API_KEY: 'local-fixture-key',
            SENTINEL_API_KEY: 'legacy-fixture-key'
        },
        stderr: 'pipe'
    });
    const client = new Client({ name: 'maskbreak-test', version: '1.0.0' });
    t.after(async () => {
        await client.close();
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    });
    await client.connect(transport);
    return client;
}

function json(res, body, status = 200) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
}

test('service_status preserves the status response without forwarding credentials', async t => {
    const status = { status: 'operational', services: { api: { status: 'operational' } }, uptime: {} };
    let request;
    const client = await fixture(t, (req, res) => {
        request = { url: req.url, auth: req.headers.authorization };
        json(res, status);
    });
    assert.equal(client.getServerVersion().version, packageInfo.version);
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['service_status']);
    const result = await client.callTool({ name: 'service_status', arguments: {} });
    assert.notEqual(result.isError, true);
    assert.deepEqual(JSON.parse(result.content[0].text), status);
    assert.deepEqual(request, { url: '/api/status', auth: undefined });
});

test('service_status accepts real outages and incomplete monitoring, and refuses broken envelopes', async t => {
    let reply;
    const client = await fixture(t, (_req, res) => json(res, reply));
    for (const status of ['degraded', 'unknown', 'down']) {
        reply = { status, services: { api: { status }, monitorHeartbeat: { status: 'unknown', stale: true } } };
        const result = await client.callTool({ name: 'service_status', arguments: {} });
        assert.notEqual(result.isError, true);
        assert.deepEqual(JSON.parse(result.content[0].text), reply);
    }
    for (const value of [{}, { error: 'unavailable' },
        { error: 'unavailable', status: 'operational', services: { api: { status: 'operational' } } }, { status: 'bogus', services: { api: { status: 'down' } } },
        ...[{}, [], null, { api: null }, { api: {} }, { api: { status: 'other' } }].map(services => ({ status: 'operational', services }))]) {
        reply = value;
        const result = await client.callTool({ name: 'service_status', arguments: {} });
        assert.equal(result.isError, true, JSON.stringify(value));
    }
});

test('HTTP failures are MCP tool errors', async t => {
    const client = await fixture(t, (_req, res) => json(res, { error: 'Temporarily unavailable' }, 503));
    const result = await client.callTool({ name: 'service_status', arguments: {} });
    assert.equal(result.isError, true);
    assert.match(JSON.parse(result.content[0].text).error, /Temporarily unavailable/);
});

test('malformed and non-object successful responses are tool errors', async t => {
    for (const body of ['<html>Unavailable</html>', 'null', '[]']) {
        await t.test(body, async t => {
            const client = await fixture(t, (_req, res) => res.end(body));
            const result = await client.callTool({ name: 'service_status', arguments: {} });
            assert.equal(result.isError, true);
            assert.match(JSON.parse(result.content[0].text).error, /invalid JSON response/i);
        });
    }
});

test('service_status rejects redirects without following or exposing their contents', async t => {
    let status;
    const seen = [];
    const client = await fixture(t, (req, res) => {
        seen.push(req.url);
        if (req.url !== '/api/status') return res.end('{"status":"operational"}');
        res.writeHead(status, { Location: '/next?untrusted-location', 'Content-Type': 'application/json' });
        res.write('{"error":"untrusted response"}');
        if (status !== 308) res.end();
    });
    for (status of [301, 302, 303, 307, 308]) {
        const result = await client.callTool({ name: 'service_status', arguments: {} });
        assert.equal(result.isError, true);
        const message = JSON.parse(result.content[0].text).error;
        assert.match(message, new RegExp('HTTP ' + status + ' redirect'));
        assert.doesNotMatch(message, /untrusted|fixture/);
    }
    assert.deepEqual(seen, Array(5).fill('/api/status'));
});

test('stalled headers and bodies produce bounded tool errors', { concurrency: true, timeout: 12000 }, async t => {
    await Promise.all(['headers', 'body'].map(stage => t.test(stage, async t => {
        const client = await fixture(t, (_req, res) => {
            if (stage === 'body') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.write('{');
            }
            // Leave either headers or body pending until the client's timeout.
        });
        const result = await client.callTool({ name: 'service_status', arguments: {} });
        assert.equal(result.isError, true);
        assert.match(JSON.parse(result.content[0].text).error, /timed out after 5000ms/);
    })));
});
