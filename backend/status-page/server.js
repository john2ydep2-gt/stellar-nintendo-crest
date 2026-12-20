'use strict';

/**
 * Public status page service (issue #115).
 *
 * Serves a public status page at /status that reports live component health
 * (Stellar Horizon / RPC node, chain indexer & event processing, optimistic
 * oracle resolvers, backend REST API) along with network latency, RPC status
 * and indexer lag metrics, plus a historical incident post-mortem log.
 *
 * Component statuses are derived from automated health probes that run on an
 * interval, so the page updates automatically without manual intervention.
 */

const fs = require('fs');
const http = require('http');
const https = require('https');
const { URL } = require('url');

const PORT = parseInt(process.env.STATUS_PAGE_PORT || '8080', 10);
const PROBE_INTERVAL_MS = parseInt(process.env.STATUS_PROBE_INTERVAL_MS || '30000', 10);
const PROBE_TIMEOUT_MS = parseInt(process.env.STATUS_PROBE_TIMEOUT_MS || '5000', 10);

const STELLAR_NETWORK = (process.env.STELLAR_NETWORK || 'mainnet').toLowerCase() === 'testnet' ? 'testnet' : 'mainnet';
const NETWORK_DEFAULTS = {
  mainnet: {
    horizon: 'https://horizon.stellar.org',
    rpc: 'https://soroban-rpc.stellar.org',
  },
  testnet: {
    horizon: 'https://horizon-testnet.stellar.org',
    rpc: 'https://soroban-testnet.stellar.org',
  },
};

const ENDPOINTS = {
  horizon: process.env.STELLAR_HORIZON_URL || NETWORK_DEFAULTS[STELLAR_NETWORK].horizon,
  rpc: process.env.STELLAR_RPC_URL || NETWORK_DEFAULTS[STELLAR_NETWORK].rpc,
  indexer: process.env.INDEXER_HEALTH_URL || 'http://localhost:3001/health',
  oracle: process.env.ORACLE_HEALTH_URL || 'http://localhost:3002/health',
  api: process.env.BACKEND_API_URL || 'http://localhost:3000/health',
};

const COMPONENTS = [
  { id: 'horizon', name: 'Stellar Horizon Node', probe: 'horizon' },
  { id: 'soroban-rpc', name: 'Soroban RPC', probe: 'rpc', rpc: true },
  { id: 'indexer', name: 'Chain Indexer & Event Processing', probe: 'indexer' },
  { id: 'oracle', name: 'Optimistic Oracle Resolvers', probe: 'oracle' },
  { id: 'api', name: 'Backend REST API', probe: 'api' },
];

const INCIDENTS_FILE = process.env.STATUS_INCIDENTS_FILE || '';

function loadIncidents() {
  if (!INCIDENTS_FILE) return [];
  try {
    const raw = fs.readFileSync(INCIDENTS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

const state = {
  components: {},
  lastUpdated: null,
  incidents: loadIncidents(),
};

function request(url, timeoutMs, options) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (err) {
      resolve({ ok: false, latencyMs: null, error: 'invalid url' });
      return;
    }

    const opts = options || {};
    const method = opts.method || 'GET';
    const body = opts.body || null;
    const headers = Object.assign({}, opts.headers || {});
    if (body) {
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
      headers['Content-Length'] = Buffer.byteLength(body);
    }

    const lib = parsed.protocol === 'https:' ? https : http;
    const startedAt = Date.now();
    const req = lib.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method,
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 400,
            statusCode: res.statusCode,
            latencyMs: Date.now() - startedAt,
            body: data,
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
    });
    req.on('error', (err) => {
      resolve({ ok: false, latencyMs: null, error: err.message });
    });
    if (body) req.write(body);
    req.end();
  });
}

function deriveStatus(result) {
  if (!result.ok) return 'outage';
  if (result.latencyMs !== null && result.latencyMs > 2000) return 'degraded';
  return 'operational';
}

function parseIndexerLag(body) {
  if (!body) return null;
  try {
    const parsed = JSON.parse(body);
    const lag = parsed.indexerLagLedgers !== undefined ? parsed.indexerLagLedgers : parsed.lagLedgers;
    return typeof lag === 'number' && Number.isFinite(lag) ? lag : null;
  } catch (err) {
    return null;
  }
}

async function probeComponent(component) {
  const target = ENDPOINTS[component.probe];
  let result;
  if (component.rpc) {
    result = await request(target, PROBE_TIMEOUT_MS, {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getHealth' }),
    });
    if (result.ok && result.body) {
      try {
        const parsed = JSON.parse(result.body);
        if (parsed.error || (parsed.result && parsed.result.status && parsed.result.status !== 'healthy')) {
          result.ok = false;
        }
      } catch (err) {
        result.ok = false;
      }
    }
  } else {
    result = await request(target, PROBE_TIMEOUT_MS);
  }
  const status = deriveStatus(result);

  const entry = {
    id: component.id,
    name: component.name,
    status,
    latencyMs: result.latencyMs,
    checkedAt: new Date().toISOString(),
  };

  if (component.id === 'soroban-rpc') {
    entry.rpcStatus = result.ok ? 'reachable' : 'unreachable';
  }

  if (component.id === 'indexer') {
    entry.indexerLagLedgers = result.ok ? parseIndexerLag(result.body) : null;
  }

  state.components[component.id] = entry;
}

async function runProbes() {
  await Promise.all(COMPONENTS.map((c) => probeComponent(c)));
  state.lastUpdated = new Date().toISOString();
}

function overallStatus() {
  const statuses = Object.values(state.components).map((c) => c.status);
  if (statuses.includes('outage')) return 'outage';
  if (statuses.includes('degraded')) return 'degraded';
  return 'operational';
}

function renderStatusPage() {
  const overall = overallStatus();
  const rows = COMPONENTS.map((c) => {
    const entry = state.components[c.id] || { status: 'unknown', latencyMs: null };
    const latency = entry.latencyMs === null || entry.latencyMs === undefined ? 'n/a' : entry.latencyMs + ' ms';
    const extra = [];
    if (entry.rpcStatus) extra.push('RPC: ' + entry.rpcStatus);
    if (entry.indexerLagLedgers !== undefined) {
      extra.push('Indexer lag: ' + (entry.indexerLagLedgers === null ? 'n/a' : entry.indexerLagLedgers + ' ledgers'));
    }
    return (
      '<tr><td>' +
      c.name +
      '</td><td class="status ' +
      entry.status +
      '">' +
      entry.status +
      '</td><td>' +
      latency +
      '</td><td>' +
      (extra.join(' &middot; ') || '&mdash;') +
      '</td></tr>'
    );
  }).join('');

  const incidents = state.incidents.map(
    (i) =>
      '<li><strong>' +
      i.date +
      '</strong> &mdash; ' +
      i.title +
      ' <em>(' +
      i.severity +
      ')</em><br/>' +
      i.summary +
      '</li>'
  ).join('');

  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/>' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"/>' +
    '<title>Platform Status</title>' +
    '<style>body{font-family:system-ui,sans-serif;margin:2rem;color:#1a1a1a}' +
    'table{border-collapse:collapse;width:100%;max-width:900px}' +
    'th,td{text-align:left;padding:.5rem;border-bottom:1px solid #e2e2e2}' +
    '.status{font-weight:600;text-transform:capitalize}' +
    '.operational{color:#1a7f37}.degraded{color:#9a6700}.outage{color:#cf222e}.unknown{color:#57606a}' +
    '.overall{font-size:1.25rem;font-weight:700;margin-bottom:1rem}' +
    'ul{max-width:900px;line-height:1.5}</style></head><body>' +
    '<h1>Platform Status</h1>' +
    '<p class="overall">Overall: <span class="status ' +
    overall +
    '">' +
    overall +
    '</span></p>' +
    '<p>Last updated: ' +
    (state.lastUpdated || 'pending first probe') +
    '</p>' +
    '<table><thead><tr><th>Component</th><th>Status</th><th>Latency</th><th>Details</th></tr></thead>' +
    '<tbody>' +
    rows +
    '</tbody></table>' +
    '<h2>Incident history</h2><ul>' +
    incidents +
    '</ul>' +
    '<script>setTimeout(function(){location.reload();},' +
    PROBE_INTERVAL_MS +
    ');</script>' +
    '</body></html>'
  );
}

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];

  if (url === '/status') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(renderStatusPage());
    return;
  }

  if (url === '/status.json') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        overall: overallStatus(),
        lastUpdated: state.lastUpdated,
        components: state.components,
        incidents: state.incidents,
      })
    );
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

runProbes().catch(() => {});
setInterval(() => {
  runProbes().catch(() => {});
}, PROBE_INTERVAL_MS);

server.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log('Status page listening on port ' + PORT + ' at /status');
});

module.exports = { server, runProbes, renderStatusPage };
