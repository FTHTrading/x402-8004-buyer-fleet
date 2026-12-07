/**
 * Strict integer-only financial math for micro-USDC (6 decimals) and ETH wei (18 decimals).
 * Zero floating-point arithmetic is permitted in any financial path.
 */

export const USDC_DECIMALS = 6n;
export const USDC_SCALE = 1_000_000n;
export const ETH_DECIMALS = 18n;
export const ETH_SCALE = 1_000_000_000_000_000_000n;

/**
 * Parse a decimal string (e.g. "12.50" or "0.001") into integer base units (BigInt).
 * Rejects floating-point numbers, scientific notation, negatives, or excess precision.
 */
export function parseDecimalToUnits(input, decimals) {
  if (typeof input === 'bigint') {
    if (input < 0n) throw new Error('Negative BigInt amount is not allowed');
    return input;
  }
  if (typeof input !== 'string') {
    throw new Error(`Expected decimal string or BigInt, received ${typeof input}`);
  }
  const clean = input.trim();
  if (!/^\d+(?:\.\d+)?$/.test(clean)) {
    throw new Error(`Invalid unsigned decimal amount: "${input}"`);
  }
  const [wholePart, fracPart = ''] = clean.split('.');
  const dec = Number(decimals);
  if (fracPart.length > dec) {
    throw new Error(`Too many decimal places in "${input}" (max ${dec})`);
  }
  const paddedFrac = fracPart.padEnd(dec, '0');
  return BigInt(wholePart + paddedFrac);
}

export function parseUsdcToMicro(input) {
  return parseDecimalToUnits(input, USDC_DECIMALS);
}

export function parseEthToWei(input) {
  return parseDecimalToUnits(input, ETH_DECIMALS);
}

/**
 * Format integer base units (BigInt) into an exact decimal string without float conversion.
 */
export function formatUnitsExact(amount, decimals, trimTrailingZeros = false) {
  const val = BigInt(amount);
  const neg = val < 0n;
  const abs = neg ? -val : val;
  const dec = Number(decimals);
  const s = abs.toString().padStart(dec + 1, '0');
  const whole = s.slice(0, s.length - dec);
  let frac = s.slice(s.length - dec);
  if (trimTrailingZeros) {
    frac = frac.replace(/0+$/, '');
  }
  const sign = neg ? '-' : '';
  return frac.length > 0 ? `${sign}${whole}.${frac}` : `${sign}${whole}`;
}

export function formatMicroUsdc(micro) {
  return `${formatUnitsExact(micro, USDC_DECIMALS)} USDC`;
}

export function formatWeiToEth(wei) {
  return `${formatUnitsExact(wei, ETH_DECIMALS, true)} ETH`;
}

/**
 * Compute integer deficit: max(0n, target - current).
 */
export function computeDeficit(targetUnits, currentUnits) {
  const t = BigInt(targetUnits);
  const c = BigInt(currentUnits);
  return t > c ? t - c : 0n;
}

/**
 * Enforce per-call and daily BigInt spend caps before any EIP-3009 signature is generated.
 */
export function assertWithinBudget({ amountMicro, perCallCapMicro, dailySpentMicro, dailyCapMicro }) {
  const amt = BigInt(amountMicro);
  const perCall = BigInt(perCallCapMicro);
  const spent = BigInt(dailySpentMicro);
  const daily = BigInt(dailyCapMicro);

  if (amt < 0n) throw new Error('Spend amount cannot be negative');
  if (amt > perCall) {
    throw new Error(
      `Per-call spend cap exceeded: requested ${formatMicroUsdc(amt)} > cap ${formatMicroUsdc(perCall)}`
    );
  }
  if (spent + amt > daily) {
    throw new Error(
      `Daily spend cap exceeded: ${formatMicroUsdc(spent)} + ${formatMicroUsdc(amt)} > cap ${formatMicroUsdc(daily)}`
    );
  }
  return {
    allowed: true,
    remainingDailyMicro: daily - (spent + amt),
  };
}
