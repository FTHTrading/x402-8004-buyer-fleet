import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  parseUsdcToMicro,
  parseEthToWei,
  formatMicroUsdc,
  formatWeiToEth,
  computeDeficit,
  assertWithinBudget,
} from '../src/lib/money.mjs';
import {
  extractAcceptAmount,
  selectEvmAccept,
  buildSignedX402Payment,
  decodeBase64Json,
} from '../src/lib/x402-client.mjs';
import {
  buildAgentRegistrationPayload,
  encodeRegisterAgentCalldata,
  computeDeliveryScoreBps,
  buildReputationFeedbackTx,
} from '../src/lib/erc8004.mjs';
import {
  buildDigitalTwinPayload,
  buildChain37332FeedbackTx,
} from '../src/lib/unykorn-chain.mjs';
import { FLEET_SPEC, CONTRACTS, UNYKORN_CHAIN_37332 } from '../src/config/fleet.mjs';
import { isExternalHttpUrl } from '../src/runners/discover-external-x402.mjs';
import { resolveRatingTags } from '../src/runners/rate-8004-base.mjs';
import { buildSampleObjectFromSchema } from '../src/runners/sweep-catalog.mjs';

test('integer-only financial math handles exact micro-USDC and wei without floats', () => {
  assert.equal(parseUsdcToMicro('0.001'), 1_000n);
  assert.equal(parseUsdcToMicro('23.00'), 23_000_000n);
  assert.equal(formatMicroUsdc(23_000_000n), '23.000000 USDC');
  assert.equal(parseEthToWei('0.002'), 2_000_000_000_000_000n);
  assert.equal(formatWeiToEth(2_000_000_000_000_000n), '0.002 ETH');
  assert.equal(computeDeficit(5_000_000n, 1_250_000n), 3_750_000n);
  assert.equal(computeDeficit(1_000_000n, 2_000_000n), 0n);

  assert.throws(() => parseUsdcToMicro(1.5), /Expected decimal string/);
  assert.throws(() => parseUsdcToMicro('-1.00'), /Invalid unsigned decimal/);
  assert.throws(() => parseUsdcToMicro('0.0000001'), /Too many decimal places/);
});

test('budget cap enforcement rejects per-call and daily overruns', () => {
  const ok = assertWithinBudget({
    amountMicro: 50_000n,
    perCallCapMicro: 250_000n,
    dailySpentMicro: 100_000n,
    dailyCapMicro: 5_000_000n,
  });
  assert.equal(ok.allowed, true);
  assert.equal(ok.remainingDailyMicro, 4_850_000n);

  assert.throws(
    () =>
      assertWithinBudget({
        amountMicro: 300_000n,
        perCallCapMicro: 250_000n,
        dailySpentMicro: 0n,
        dailyCapMicro: 5_000_000n,
      }),
    /Per-call spend cap exceeded/
  );

  assert.throws(
    () =>
      assertWithinBudget({
        amountMicro: 200_000n,
        perCallCapMicro: 250_000n,
        dailySpentMicro: 4_900_000n,
        dailyCapMicro: 5_000_000n,
      }),
    /Daily spend cap exceeded/
  );
});

test('x402 accept selector prefers Base 8453 exact EVM rail and signs EIP-3009 authorization', async () => {
  const challenge = {
    x402Version: 2,
    accepts: [
      {
        scheme: 'exact',
        network: 'eip155:137',
        asset: CONTRACTS.USDC,
        payTo: '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB',
        maxAmountRequired: '5000',
      },
      {
        scheme: 'exact',
        network: 'eip155:8453',
        asset: CONTRACTS.USDC,
        payTo: '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB',
        amount: '10000',
        extra: { name: 'USD Coin', version: '2' },
      },
    ],
  };

  const selected = selectEvmAccept(challenge, 8453);
  assert.ok(selected);
  assert.equal(selected.chainId, 8453);
  assert.equal(selected.amountMicro, 10_000n);
  assert.equal(extractAcceptAmount(selected.accept), 10_000n);

  // Deterministic Anvil test private key #0 (test-only, never used on mainnet)
  const testPrivKey = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
  const signed = await buildSignedX402Payment({
    challenge,
    accept: selected.accept,
    chainId: selected.chainId,
    privateKey: testPrivKey,
    perCallCapMicro: 250_000n,
    dailySpentMicro: 0n,
    dailyCapMicro: 5_000_000n,
  });

  assert.equal(signed.version, 2);
  assert.equal(signed.headerName, 'PAYMENT-SIGNATURE');
  assert.equal(signed.amountMicro, 10_000n);
  const decoded = decodeBase64Json(signed.headerValue);
  assert.equal(decoded.x402Version, 2);
  assert.equal(decoded.scheme, undefined);
  assert.equal(decoded.accepted.scheme, 'exact');
  assert.equal(decoded.accepted.network, 'eip155:8453');
  assert.equal(decoded.payload.authorization.value, '10000');
  assert.match(decoded.payload.signature, /^0x[0-9a-fA-F]{130}$/);
});

test('x402 v1 backward compatibility keeps top-level scheme/network and X-PAYMENT header', async () => {
  const challengeV1 = {
    x402Version: 1,
    accepts: [
      {
        scheme: 'exact',
        network: 'base',
        asset: CONTRACTS.USDC,
        payTo: '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB',
        maxAmountRequired: '1000',
        extra: { name: 'USD Coin', version: '2' },
      },
    ],
  };

  const selected = selectEvmAccept(challengeV1, 8453);
  assert.ok(selected);
  const testPrivKey = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
  const signed = await buildSignedX402Payment({
    challenge: challengeV1,
    accept: selected.accept,
    chainId: selected.chainId,
    privateKey: testPrivKey,
    perCallCapMicro: 250_000n,
    dailySpentMicro: 0n,
    dailyCapMicro: 5_000_000n,
  });

  assert.equal(signed.version, 1);
  assert.equal(signed.headerName, 'X-PAYMENT');
  const decoded = decodeBase64Json(signed.headerValue);
  assert.equal(decoded.x402Version, 1);
  assert.equal(decoded.scheme, 'exact');
  assert.equal(decoded.network, 'base');
});

test('ERC-8004 registration calldata and reputation feedback score are deterministic', () => {
  const spec = FLEET_SPEC[0];
  const { doc, dataUri } = buildAgentRegistrationPayload(
    spec,
    '0x000000000000000000000000000000000000dEaD'
  );
  assert.equal(doc.x402Support, true);
  assert.ok(dataUri.startsWith('data:application/json;base64,'));

  const regData = encodeRegisterAgentCalldata(dataUri);
  assert.match(regData, /^0x[0-9a-fA-F]+$/);

  const scoreBps = computeDeliveryScoreBps({
    httpOk: true,
    schemaValid: true,
    receiptPresent: true,
    latencyMs: 420,
  });
  assert.equal(scoreBps, 10000n);

  const rep = buildReputationFeedbackTx({
    targetAgentId: 1208849n,
    scoreBps,
    endpoint: 'https://twin.unykorn.org/risk',
    evidenceObject: { ok: true, status: 200 },
  });
  assert.equal(rep.to, CONTRACTS.ERC8004_REPUTATION_REGISTRY);
  assert.equal(rep.scoreBps, '10000');
  assert.match(rep.feedbackHash, /^0x[0-9a-fA-F]{64}$/);
  assert.match(rep.data, /^0x[0-9a-fA-F]+$/);
});

test('UnyKorn Record Chain 37332 digital twin payload and feedback calldata are deterministic', () => {
  const spec = FLEET_SPEC[0];
  const addr = '0x9C17A4d25150D08A59358B80c8988Bb37335531B';
  const { doc, dataUri } = buildDigitalTwinPayload(spec, addr);
  assert.equal(doc.digitalTwinOf, `eip155:8453:${addr}`);
  assert.equal(doc.mirrorChain, 'eip155:37332');
  assert.ok(dataUri.startsWith('data:application/json;base64,'));

  const fb = buildChain37332FeedbackTx({
    targetAgentId: 164n,
    scoreBps: 9800n,
    endpoint: 'https://twin.unykorn.org/openapi.json',
    evidenceObject: { ok: true, testedCount: 10 },
  });
  assert.equal(fb.to, UNYKORN_CHAIN_37332.reputationRegistry);
  assert.equal(fb.chainId, 37332);
  assert.equal(fb.scoreBps, '9800');
  assert.match(fb.feedbackHash, /^0x[0-9a-fA-F]{64}$/);
  assert.match(fb.data, /^0x[0-9a-fA-F]+$/);
});

test('transparent rating tags and honest failure scoring work deterministically', () => {
  const ext = resolveRatingTags('external');
  assert.equal(ext.tag1, 'x402-independent');
  assert.equal(ext.tag2, 'verified-receipt');

  const can = resolveRatingTags('canary');
  assert.equal(can.tag1, 'x402-sla-canary');
  assert.equal(can.tag2, 'operator-canary');

  assert.throws(() => resolveRatingTags('invalid'), /Must be "external" or "canary"/);

  const failScore = computeDeliveryScoreBps({
    httpOk: false,
    schemaValid: false,
    receiptPresent: false,
    latencyMs: 500,
  });
  assert.equal(failScore, 0n);
});

test('external x402 filter excludes UnyKorn origins and allows third-party hosts', () => {
  assert.equal(isExternalHttpUrl('https://twin.unykorn.org/risk'), false);
  assert.equal(isExternalHttpUrl('https://genesis402.com/health'), false);
  assert.equal(isExternalHttpUrl('https://ai.3fs.app/api/x402'), false);
  assert.equal(isExternalHttpUrl('https://api.example.com/v1/x402/quote'), true);
});

test('all 6 per-agent packages contain valid agent-card.json matching fleet-wallets.json', () => {
  const manifest = JSON.parse(fs.readFileSync('fleet-wallets.json', 'utf8'));
  assert.equal(manifest.agents.length, 6);
  for (const agent of manifest.agents) {
    const cardPath = path.join('agents', agent.id, 'agent-card.json');
    assert.ok(fs.existsSync(cardPath), `Missing ${cardPath}`);
    const card = JSON.parse(fs.readFileSync(cardPath, 'utf8'));
    assert.equal(card.wallet, agent.address);
    assert.equal(card.identities.base8453.agentId, agent.erc8004AgentId);
    assert.equal(card.identities.unykorn37332.agentId, agent.chain37332AgentId);
  }
});

test('nested OpenAPI schema builder populates params for BTC, EVM, and Merkle routes', () => {
  const btcBody = buildSampleObjectFromSchema(
    {
      type: 'object',
      required: ['params'],
      properties: {
        params: {
          type: 'object',
          required: ['address'],
          properties: {
            address: { type: 'string', description: 'mainnet Bitcoin address (bech32)' },
          },
        },
      },
    },
    '/btc-address-txs'
  );
  assert.match(btcBody.params.address, /^bc1/);

  const evmBody = buildSampleObjectFromSchema(
    {
      type: 'object',
      required: ['params'],
      properties: {
        params: {
          type: 'object',
          required: ['address'],
          properties: {
            address: { type: 'string', description: 'EVM wallet address' },
          },
        },
      },
    },
    '/check/address'
  );
  assert.match(evmBody.params.address, /^0x[0-9a-fA-F]{40}$/);

  const merkleBody = buildSampleObjectFromSchema(
    {
      type: 'object',
      required: ['params'],
      properties: {
        params: {
          type: 'object',
          required: ['leaves'],
          properties: {
            leaves: { type: 'array' },
          },
        },
      },
    },
    '/merkle-root'
  );
  assert.equal(Array.isArray(merkleBody.params.leaves), true);
  assert.equal(merkleBody.params.leaves.length, 2);
  assert.match(merkleBody.params.leaves[0], /^0x[0-9a-fA-F]{64}$/);
});
