'use strict';

/**
 * Static lookup tables.
 *
 * Zero runtime dependencies on purpose: this action has to run on a stock
 * GitHub runner with nothing but `node20` installed.
 */

/**
 * Plain chain names that still show up in the wild (mostly v1-era servers).
 * Mapping them to CAIP-2 lets the body/header cross-check avoid false alarms
 * instead of failing a server for saying "base" where v2 wants "eip155:8453".
 */
const CAIP2_ALIAS = {
  ethereum: 'eip155:1',
  mainnet: 'eip155:1',
  base: 'eip155:8453',
  'base-mainnet': 'eip155:8453',
  'base-sepolia': 'eip155:84532',
  sepolia: 'eip155:11155111',
  polygon: 'eip155:137',
  'polygon-mainnet': 'eip155:137',
  'polygon-amoy': 'eip155:80002',
  amoy: 'eip155:80002',
  avalanche: 'eip155:43114',
  'avalanche-fuji': 'eip155:43115',
  optimism: 'eip155:10',
  arbitrum: 'eip155:42161',
  'arbitrum-one': 'eip155:42161',
  sei: 'eip155:1329',
  iotex: 'eip155:4689',
  sonic: 'eip155:146',
  unichain: 'eip155:130',
  worldchain: 'eip155:480',
  solana: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
  'solana-mainnet': 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
  'solana-devnet': 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
  'solana-testnet': 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
};

/**
 * EIP-712 domains of the stablecoins people actually accept.
 *
 * `name` and `version` are hashed into the token's domain separator. When a
 * server advertises a token we know and its declared domain disagrees with the
 * contract's real domain, the payer signs a domain the token will reject — the
 * payment never settles and the buyer blames the endpoint.
 *
 * Keys are `"<caip2>|<asset lowercased>"`.
 */
const KNOWN_EIP712_DOMAINS = {
  'eip155:1|0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': { name: 'USD Coin', version: '2' },
  'eip155:1|0xdac17f958d2ee523a2206206994597c13d831ec7': { name: 'Tether USD', version: '1' },
  'eip155:8453|0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': { name: 'USD Coin', version: '2' },
  'eip155:8453|0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42': { name: 'EURC', version: '2' },
  'eip155:84532|0x036cbd53842c5426634e7929541ec2318f3dcf7e': { name: 'USDC', version: '2' },
  'eip155:137|0x3c499c542cef5e3811e1192ce70d8cc03d5c3359': { name: 'USD Coin', version: '2' },
  'eip155:137|0x2791bca1f2de4661ed88a30c99a7a9449aa84174': { name: 'USD Coin', version: '2' },
  'eip155:10|0x0b2c639c533813f4aa9d7837caf62653d097ff85': { name: 'USD Coin', version: '2' },
  'eip155:42161|0xaf88d065e77c8cc2239327c5edb3a432268e5831': { name: 'USD Coin', version: '2' },
};

/**
 * Protocol-level keys that belong on the accept, never inside `extra`.
 * v1 servers that were patched into v2 shape tend to leave a copy in `extra`,
 * which makes clients disagree about which price is authoritative.
 */
const FORBIDDEN_EXTRA_KEYS = [
  'accepts',
  'amount',
  'asset',
  'description',
  'maxAmountRequired',
  'maxTimeoutSeconds',
  'mimeType',
  'network',
  'payTo',
  'resource',
  'scheme',
  'x402Version',
];

const CAIP2_RE = /^([a-z0-9-]{3,8}):([A-Za-z0-9._-]{1,64})$/;
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ATOMIC_RE = /^[0-9]+$/;

/** Aggregate a plain chain name (or a CAIP-2 id) into a CAIP-2 id. */
function normalizeNetwork(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw) return '';
  const alias = CAIP2_ALIAS[raw.toLowerCase()];
  if (alias) return alias;
  if (raw.includes(':')) {
    const [ns, ref] = raw.split(':');
    return `${ns.toLowerCase()}:${ref}`;
  }
  return raw.toLowerCase();
}

function networkNamespace(value) {
  const net = normalizeNetwork(value);
  const i = net.indexOf(':');
  return i === -1 ? '' : net.slice(0, i);
}

function isCaip2(value) {
  if (typeof value !== 'string') return false;
  const m = value.trim().match(CAIP2_RE);
  if (!m) return false;
  if (m[1] === 'eip155') return /^[0-9]+$/.test(m[2]);
  return true;
}

function isEvmAddress(value) {
  return typeof value === 'string' && EVM_ADDRESS_RE.test(value.trim());
}

function isBase58Address(value) {
  return typeof value === 'string' && BASE58_RE.test(value.trim());
}

/**
 * Atomic amounts are integer strings ("20000" = 0.02 USDC at 6 decimals).
 * Floats, exponent notation and decimal points are the classic mistake: the
 * client truncates or rounds and underpays.
 */
function isAtomicAmount(value) {
  if (typeof value === 'string') return ATOMIC_RE.test(value.trim());
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0;
  if (typeof value === 'bigint') return value > 0n;
  return false;
}

function amountIsPositive(value) {
  try {
    return BigInt(String(value).trim()) > 0n;
  } catch {
    return false;
  }
}

/** Shorten long strings for table cells and PR comments. */
function short(value, max = 42) {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length <= max ? text : `${text.slice(0, max - 1)}\u2026`;
}

module.exports = {
  CAIP2_ALIAS,
  KNOWN_EIP712_DOMAINS,
  FORBIDDEN_EXTRA_KEYS,
  normalizeNetwork,
  networkNamespace,
  isCaip2,
  isEvmAddress,
  isBase58Address,
  isAtomicAmount,
  amountIsPositive,
  short,
};
