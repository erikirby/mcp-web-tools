import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import * as dns from 'node:dns';
import * as https from 'node:https';
import * as http from 'node:http';
import * as tls from 'node:tls';
import * as net from 'node:net';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const whois = require('whois');
import { z } from 'zod';

const server = new McpServer({
  name: 'mcp-web-tools',
  version: '1.0.0',
}, {
  capabilities: { tools: {} },
});

server.registerTool('dns_lookup', {
  description: 'Look up DNS records for a domain. Returns A, AAAA, MX, NS, TXT, and CNAME records.',
  inputSchema: z.object({
    domain: z.string().describe('Domain name to look up (e.g. example.com)'),
  }),
}, async ({ domain }) => {
  const recordTypes = ['A', 'AAAA', 'MX', 'NS', 'TXT', 'CNAME'] as const;
  const records: Record<string, string[]> = {};

  for (const type of recordTypes) {
    try {
      const result = await dns.promises.resolve(domain, type);
      records[type] = (Array.isArray(result) ? result : [result]).map(r => String(r));
    } catch {
      records[type] = [];
    }
  }

  return {
    content: [{ type: 'text', text: JSON.stringify({ domain, records }, null, 2) }],
  };
});

server.registerTool('http_status', {
  description: 'Check HTTP response status and headers for a URL. Returns status code, timing, and response headers.',
  inputSchema: z.object({
    url: z.string().describe('URL to check (e.g. https://example.com)'),
    timeout: z.number().optional().default(10000).describe('Timeout in milliseconds'),
  }),
}, async ({ url, timeout = 10000 }) => {
  return new Promise((resolve) => {
    const start = Date.now();
    const parsed = new URL(url);
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.get(url, { timeout, headers: { 'user-agent': 'MCP-WebTools/1.0' } }, (res) => {
      const elapsed = Date.now() - start;
      let body = '';
      res.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      res.on('end', () => {
        resolve({
          content: [{ type: 'text', text: JSON.stringify({
            url, statusCode: res.statusCode, statusMessage: res.statusMessage,
            headers: res.headers, timing: `${elapsed}ms`, bodyPreview: body.substring(0, 500),
          }, null, 2) }],
        });
      });
    });
    req.on('timeout', () => { req.destroy(); });
    req.on('error', (err) => {
      resolve({ content: [{ type: 'text', text: JSON.stringify({ url, error: err.message }, null, 2) }] });
    });
  });
});

server.registerTool('ssl_info', {
  description: 'Check SSL/TLS certificate details for a domain. Returns issuer, subject, expiry dates, and SANs.',
  inputSchema: z.object({
    domain: z.string().describe('Domain to check (e.g. example.com)'),
    port: z.number().optional().default(443).describe('Port number'),
  }),
}, async ({ domain, port = 443 }) => {
  return new Promise((resolve) => {
    const socket = tls.connect(port, domain, { servername: domain }, () => {
      const cert = socket.getPeerCertificate(true);
      socket.end();
      resolve({
        content: [{ type: 'text', text: JSON.stringify({
          domain, port,
          validTo: cert.valid_to, validFrom: cert.valid_from,
          subject: cert.subject, issuer: cert.issuer,
          subjectaltname: cert.subjectaltname?.split(', ').filter(Boolean) || [],
          fingerprint: cert.fingerprint, serialNumber: cert.serialNumber,
          bits: cert.bits,
        }, null, 2) }],
      });
    });
    socket.on('error', (err) => {
      resolve({ content: [{ type: 'text', text: JSON.stringify({ domain, error: err.message }, null, 2) }] });
    });
    socket.setTimeout(10000, () => {
      socket.destroy();
      resolve({ content: [{ type: 'text', text: JSON.stringify({ domain, error: 'Connection timed out' }, null, 2) }] });
    });
  });
});

server.registerTool('whois_lookup', {
  description: 'Perform a WHOIS lookup for a domain. Returns registration details, expiry dates, and registrar info.',
  inputSchema: z.object({
    domain: z.string().describe('Domain to look up (e.g. example.com)'),
  }),
}, async ({ domain }) => {
  return new Promise((resolve) => {
    (whois as any).lookup(domain, (err: Error | null, data: string) => {
      if (err) {
        resolve({ content: [{ type: 'text', text: JSON.stringify({ domain, error: err.message }, null, 2) }] });
      } else {
        const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
        resolve({ content: [{ type: 'text', text: text.substring(0, 5000) }] });
      }
    });
  });
});

server.registerTool('port_check', {
  description: 'Check if a TCP port is open on a host. Simple connectivity test.',
  inputSchema: z.object({
    host: z.string().describe('Hostname or IP address'),
    port: z.number().describe('TCP port number'),
    timeout: z.number().optional().default(5000).describe('Timeout in milliseconds'),
  }),
}, async ({ host, port, timeout = 5000 }) => {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = new net.Socket();
    socket.setTimeout(timeout);
    socket.on('connect', () => {
      const elapsed = Date.now() - start;
      socket.destroy();
      resolve({ content: [{ type: 'text', text: JSON.stringify({ host, port, open: true, timing: `${elapsed}ms` }, null, 2) }] });
    });
    socket.on('error', () => {
      socket.destroy();
      resolve({ content: [{ type: 'text', text: JSON.stringify({ host, port, open: false, timing: `${Date.now() - start}ms` }, null, 2) }] });
    });
    socket.on('timeout', () => {
      socket.destroy();
      resolve({ content: [{ type: 'text', text: JSON.stringify({ host, port, open: false, error: 'Timed out' }, null, 2) }] });
    });
    socket.connect(port, host);
  });
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch(() => process.exit(1));
