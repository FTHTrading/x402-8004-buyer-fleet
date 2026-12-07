/**
 * ERC-8004 Identity & Reputation Registry helpers on Base Mainnet (eip155:8453).
 *
 * Verified Base Mainnet Registries:
 *  - Identity Registry:   0x8004A169FB4a3325136EB29fA0ceB6D2e539a432
 *  - Reputation Registry: 0x8004BAa17C55a88189AE136b182e5fdA19dE9b63
 */
import crypto from 'node:crypto';
import { encodeFunctionData, parseAbi } from 'viem';
import { BASE_CHAIN_ID, CONTRACTS } from '../config/fleet.mjs';

export const ERC8004_IDENTITY_ABI = parseAbi([
  'function register(string agentURI) external returns (uint256 agentId)',
  'function tokenURI(uint256 tokenId) external view returns (string)',
  'function balanceOf(address owner) external view returns (uint256)',
]);

export const ERC8004_REPUTATION_ABI = parseAbi([
  'function giveFeedback(uint256 agentId, int128 value, uint8 valueDecimals, string tag1, string tag2, string endpoint, string feedbackURI, bytes32 feedbackHash) external',
]);

/**
 * Build an ERC-8004 compliant agent registration metadata object & data URI.
 */
export function buildAgentRegistrationPayload(agentSpec, address) {
  const doc = {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: agentSpec.name,
    description: agentSpec.description,
    active: true,
    x402Support: true,
    role: agentSpec.role,
    wallet: address,
    chainId: BASE_CHAIN_ID,
    tags: agentSpec.tags,
    services: [
      {
        name: 'x402-buyer-client',
        protocol: 'x402',
        version: '2.0',
        network: `eip155:${BASE_CHAIN_ID}`,
      },
    ],
    supportedTrust: ['reputation', 'x402-receipt'],
  };
  const json = JSON.stringify(doc);
  const dataUri = `data:application/json;base64,${Buffer.from(json, 'utf8').toString('base64')}`;
  return { doc, dataUri };
}

/**
 * Encode ERC-8004 IdentityRegistry.register(agentURI) calldata.
 */
export function encodeRegisterAgentCalldata(agentURI) {
  return encodeFunctionData({
    abi: ERC8004_IDENTITY_ABI,
    functionName: 'register',
    args: [agentURI],
  });
}

/**
 * Compute deterministic integer reputation score (0..10000 = 0.00..100.00, 2 decimals)
 * from a verified x402 delivery result. Zero floating-point math.
 */
export function computeDeliveryScoreBps({ httpOk, schemaValid, receiptPresent, latencyMs }) {
  let score = 0n;
  if (httpOk) score += 5000n;          // 50.00 pts for 200 OK
  if (schemaValid) score += 2500n;     // 25.00 pts for valid JSON/schema payload
  if (receiptPresent) score += 1500n;  // 15.00 pts for x402 payment-response / receipt
  const lat = BigInt(Math.max(0, Math.trunc(latencyMs || 0)));
  if (httpOk) {
    if (lat <= 1500n) score += 1000n;  // 10.00 pts fast (<1.5s)
    else if (lat <= 4000n) score += 600n;
    else if (lat <= 8000n) score += 300n;
  }
  return score; // int128 with valueDecimals = 2 (e.g., 9600 -> 96.00)
}

/**
 * Build ERC-8004 ReputationRegistry.giveFeedback calldata and evidence hash.
 */
export function buildReputationFeedbackTx({
  targetAgentId,
  scoreBps,
  tag1 = 'x402-delivery',
  tag2 = 'verified',
  endpoint,
  evidenceObject,
}) {
  const canonical = JSON.stringify(evidenceObject);
  const feedbackHash = `0x${crypto.createHash('sha256').update(canonical, 'utf8').digest('hex')}`;
  const feedbackURI = `data:application/json;base64,${Buffer.from(canonical, 'utf8').toString('base64')}`;

  const data = encodeFunctionData({
    abi: ERC8004_REPUTATION_ABI,
    functionName: 'giveFeedback',
    args: [
      BigInt(targetAgentId),
      BigInt(scoreBps),
      2,
      tag1,
      tag2,
      endpoint,
      feedbackURI,
      feedbackHash,
    ],
  });

  return {
    to: CONTRACTS.ERC8004_REPUTATION_REGISTRY,
    chainId: BASE_CHAIN_ID,
    data,
    feedbackHash,
    feedbackURI,
    scoreBps: BigInt(scoreBps).toString(),
  };
}
