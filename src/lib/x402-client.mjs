/**
 * Independent x402 v1 & v2 Client with EIP-3009 TransferWithAuthorization signing.
 *
 * Compatible with UnyKorn Hub wire format:
 *  - x402 v1: JSON body.accepts, network "base"
 *  - x402 v2: base64-encoded `payment-required` header, network "eip155:8453"
 *
 * Enforces strict BigInt per-call and daily spend caps before any signature is created.
 */
import crypto from 'node:crypto';
import { getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { assertWithinBudget } from './money.mjs';

export const EVM_NETWORK_CHAIN_IDS = Object.freeze({
  base: 8453,
  'eip155:8453': 8453,
  'base-sepolia': 84532,
  'eip155:84532': 84532,
  polygon: 137,
  'eip155:137': 137,
});

export function chainIdForNetwork(network) {
  return EVM_NETWORK_CHAIN_IDS[String(network || '').toLowerCase()] ?? null;
}

export function decodeBase64Json(b64) {
  const jsonStr = Buffer.from(String(b64).trim(), 'base64').toString('utf8');
  return JSON.parse(jsonStr);
}

export function encodeBase64Json(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
}

/**
 * Parse a 402 Payment Required challenge from headers or JSON body.
 */
export async function parse402Challenge(response) {
  const hdr =
    response.headers.get('payment-required') ||
    response.headers.get('x-payment-required') ||
    response.headers.get('www-authenticate');

  if (hdr) {
    try {
      return { source: 'header-base64', challenge: decodeBase64Json(hdr) };
    } catch {
      // fall through
    }
    try {
      return { source: 'header-json', challenge: JSON.parse(hdr) };
    } catch {
      // fall through
    }
  }

  const text = await response.clone().text();
  try {
    return { source: 'body-json', challenge: JSON.parse(text) };
  } catch {
    return { source: 'unparseable', challenge: null, rawPreview: text.slice(0, 300) };
  }
}

/**
 * Extract integer required amount (BigInt base units) from an accept entry.
 */
export function extractAcceptAmount(accept) {
  const raw = [accept?.maxAmountRequired, accept?.amount]
    .filter((v) => v !== undefined && v !== null && v !== '')
    .map((v) => {
      const s = String(v).trim();
      if (!/^\d+$/.test(s)) throw new Error(`Non-integer x402 accept amount: "${s}"`);
      return BigInt(s);
    });
  if (!raw.length) throw new Error('x402 accept entry missing integer amount');
  return raw.reduce((a, b) => (a > b ? a : b));
}

/**
 * Select the best non-custodial EVM `exact` accept rail (preferring Base 8453).
 */
export function selectEvmAccept(challenge, preferChainId = 8453) {
  const accepts = Array.isArray(challenge?.accepts) ? challenge.accepts : [];
  const candidates = accepts
    .map((accept, idx) => ({
      accept,
      idx,
      chainId: chainIdForNetwork(accept?.network),
    }))
    .filter(
      (c) =>
        c.chainId !== null &&
        String(c.accept?.scheme || '').toLowerCase() === 'exact' &&
        /^0x[0-9a-fA-F]{40}$/.test(String(c.accept?.asset || '')) &&
        /^0x[0-9a-fA-F]{40}$/.test(String(c.accept?.payTo || '')) &&
        !c.accept?.extra?.pay_first
    );

  if (!candidates.length) return null;

  candidates.sort((x, y) => {
    if (x.chainId === preferChainId && y.chainId !== preferChainId) return -1;
    if (y.chainId === preferChainId && x.chainId !== preferChainId) return 1;
    const ax = extractAcceptAmount(x.accept);
    const ay = extractAcceptAmount(y.accept);
    return ax < ay ? -1 : ax > ay ? 1 : x.idx - y.idx;
  });

  const best = candidates[0];
  return {
    accept: best.accept,
    chainId: best.chainId,
    amountMicro: extractAcceptAmount(best.accept),
  };
}

/**
 * Sign an EIP-3009 TransferWithAuthorization header for x402 v1/v2.
 */
export async function buildSignedX402Payment({
  challenge,
  accept,
  chainId,
  privateKey,
  perCallCapMicro,
  dailySpentMicro = 0n,
  dailyCapMicro,
}) {
  const amountMicro = extractAcceptAmount(accept);

  assertWithinBudget({
    amountMicro,
    perCallCapMicro,
    dailySpentMicro,
    dailyCapMicro: dailyCapMicro ?? perCallCapMicro,
  });

  const account = privateKeyToAccount(privateKey);
  const nowSec = Math.floor(Date.now() / 1000);
  const ttlSec = Math.min(Math.max(Number(accept.maxTimeoutSeconds || 300), 30), 3600);
  const nonce = `0x${crypto.randomBytes(32).toString('hex')}`;

  const authorization = {
    from: getAddress(account.address),
    to: getAddress(accept.payTo),
    value: amountMicro.toString(),
    validAfter: String(nowSec - 60),
    validBefore: String(nowSec + ttlSec),
    nonce,
  };

  const signature = await account.signTypedData({
    domain: {
      name: accept.extra?.name || 'USD Coin',
      version: accept.extra?.version || '2',
      chainId,
      verifyingContract: getAddress(accept.asset),
    },
    types: {
      TransferWithAuthorization: [
        { name: 'from', type: 'address' },
        { name: 'to', type: 'address' },
        { name: 'value', type: 'uint256' },
        { name: 'validAfter', type: 'uint256' },
        { name: 'validBefore', type: 'uint256' },
        { name: 'nonce', type: 'bytes32' },
      ],
    },
    primaryType: 'TransferWithAuthorization',
    message: {
      from: authorization.from,
      to: authorization.to,
      value: amountMicro,
      validAfter: BigInt(authorization.validAfter),
      validBefore: BigInt(authorization.validBefore),
      nonce,
    },
  });

  const version = Number(challenge?.x402Version || 1);
  const payload =
    version >= 2
      ? {
          x402Version: version,
          accepted: accept,
          payload: {
            signature,
            authorization,
          },
        }
      : {
          x402Version: version,
          scheme: 'exact',
          network: accept.network,
          payload: {
            signature,
            authorization,
          },
        };

  const encoded = encodeBase64Json(payload);
  return {
    version,
    headerName: version >= 2 ? 'PAYMENT-SIGNATURE' : 'X-PAYMENT',
    headerValue: encoded,
    amountMicro,
    authorization,
    payload,
  };
}

/**
 * Probe an endpoint (free) or pay it (if payConfig is provided).
 * Single-retry rule: never pays twice if the paid retry is rejected.
 */
export async function callX402Endpoint(url, { method = 'GET', body = null, headers = {}, timeoutMs = 12000, payConfig = null } = {}) {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const reqInit = {
    method,
    headers: {
      Accept: 'application/json',
      'User-Agent': 'UnyKorn-Independent-x402-Fleet/1.0',
      ...headers,
    },
    signal: controller.signal,
  };
  if (body !== null && method !== 'GET' && method !== 'HEAD') {
    reqInit.body = typeof body === 'string' ? body : JSON.stringify(body);
    if (!reqInit.headers['Content-Type']) {
      reqInit.headers['Content-Type'] = 'application/json';
    }
  }

  try {
    const firstRes = await fetch(url, reqInit);
    const probeLatencyMs = Date.now() - startedAt;

    if (firstRes.status !== 402) {
      const text = await firstRes.text();
      return {
        url,
        method,
        status: firstRes.status,
        ok: firstRes.ok,
        is402: false,
        paid: false,
        latencyMs: probeLatencyMs,
        bodyPreview: text.slice(0, 300),
      };
    }

    const parsed = await parse402Challenge(firstRes);
    const selected = parsed.challenge ? selectEvmAccept(parsed.challenge, 8453) : null;

    if (!payConfig) {
      return {
        url,
        method,
        status: 402,
        ok: Boolean(selected),
        is402: true,
        paid: false,
        latencyMs: probeLatencyMs,
        challengeSource: parsed.source,
        x402Version: parsed.challenge?.x402Version ?? null,
        selectedNetwork: selected?.accept?.network ?? null,
        amountMicro: selected ? selected.amountMicro.toString() : null,
        payTo: selected?.accept?.payTo ?? null,
        asset: selected?.accept?.asset ?? null,
      };
    }

    if (!selected) {
      return {
        url,
        method,
        status: 402,
        ok: false,
        is402: true,
        paid: false,
        latencyMs: probeLatencyMs,
        error: 'No compatible EVM exact x402 accept option found',
      };
    }

    const signed = await buildSignedX402Payment({
      challenge: parsed.challenge,
      accept: selected.accept,
      chainId: selected.chainId,
      privateKey: payConfig.privateKey,
      perCallCapMicro: payConfig.perCallCapMicro,
      dailySpentMicro: payConfig.dailySpentMicro ?? 0n,
      dailyCapMicro: payConfig.dailyCapMicro,
    });

    const paidStart = Date.now();
    const paidRes = await fetch(url, {
      ...reqInit,
      headers: {
        ...reqInit.headers,
        [signed.headerName]: signed.headerValue,
      },
    });
    const paidLatencyMs = Date.now() - paidStart;
    const paidText = await paidRes.text();
    let paidJson = null;
    try {
      paidJson = JSON.parse(paidText);
    } catch {
      // non-JSON response
    }

    const paymentResponseHeader =
      paidRes.headers.get('payment-response') || paidRes.headers.get('x-payment-response') || null;

    return {
      url,
      method,
      status: paidRes.status,
      ok: paidRes.ok,
      is402: true,
      paid: paidRes.ok,
      latencyMs: probeLatencyMs + paidLatencyMs,
      probeLatencyMs,
      paidLatencyMs,
      x402Version: signed.version,
      amountMicro: signed.amountMicro.toString(),
      payTo: signed.authorization.to,
      paymentResponseHeader,
      responseJson: paidJson,
      bodyPreview: paidText.slice(0, 300),
    };
  } catch (err) {
    return {
      url,
      method,
      status: null,
      ok: false,
      is402: false,
      paid: false,
      latencyMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}
