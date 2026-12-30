#!/usr/bin/env node
// Maskbreak public API health over stdio.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { readFileSync } from 'node:fs';

// Read the version rather than hardcoding it — it had drifted to 0.1.0 while
// the package was 0.1.2, so every client saw the wrong version.
const { version: VERSION } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8')
);

const BASE = (process.env.SENTINEL_BASE_URL || 'https://maskbreak.com').replace(/\/+$/, '');
const TIMEOUT_MS = 5000;

const STATES = new Set(['operational', 'degraded', 'down', 'unknown']);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function validStatus(data) {
  if (!isObject(data) || data.error != null || !STATES.has(data.status) || !isObject(data.services)) return false;
  const services = Object.values(data.services);
  return services.length > 0 && services.every(item => isObject(item) && STATES.has(item.status));
}

async function requestJson(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE}${path}`, {
      redirect: 'manual',
      headers: { 'Accept': 'application/json', 'User-Agent': `maskbreak-mcp/${VERSION}` },
      signal: controller.signal
    });
    if (res.status >= 300 && res.status < 400) {
      controller.abort();
      throw new Error(`Maskbreak refused HTTP ${res.status} redirect. Use the final API endpoint.`);
    }
    let data;
    try {
      data = await res.json();
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      data = null;
    }
    if (!res.ok) {
      throw new Error(data?.error || `HTTP ${res.status}`);
    }
    if (!validStatus(data)) {
      throw new Error('Invalid JSON response from Maskbreak API');
    }
    return data;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error(`Maskbreak request timed out after ${TIMEOUT_MS}ms`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function text(obj) {
  return { content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] };
}

const server = new McpServer({ name: 'maskbreak', version: VERSION });

server.tool(
  'service_status',
  'Current operational status of the Maskbreak API: uptime, per-service health, and average latency.',
  {},
  async () => {
    try {
      return text(await requestJson('/api/status'));
    } catch (e) {
      return { ...text({ error: e.message }), isError: true };
    }
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
