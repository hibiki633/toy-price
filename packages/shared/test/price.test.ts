import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CurrencyCode } from '@toy-price/api-types';
import {
  calculatePremiumRate,
  calculateYenMultiplier,
  centsToYuan,
  convertToCnyCents,
  yuanToCents,
} from '../dist/index.js';

describe('price utilities', () => {
  it('converts between cents and yuan', () => {
    assert.equal(centsToYuan(19900), '199.00');
    assert.equal(centsToYuan(5990), '59.90');
    assert.equal(yuanToCents(69.9), 6990);
    assert.equal(yuanToCents('128.50'), 12850);
    assert.equal(yuanToCents(' 128.50 '), 12850);
    assert.equal(yuanToCents('0'), 0);
    assert.throws(() => yuanToCents(''), RangeError);
    assert.throws(() => yuanToCents('   '), RangeError);
    assert.throws(() => yuanToCents('\t\n'), RangeError);
    assert.throws(() => yuanToCents('abc'), RangeError);
  });

  it('converts JPY and CNY to CNY cents', () => {
    assert.equal(convertToCnyCents(15800, CurrencyCode.CNY), 15800);
    assert.equal(convertToCnyCents(5000, CurrencyCode.JPY, 0.05), 25000);
  });

  it('calculates premium and discount rate accurately', () => {
    assert.equal(calculatePremiumRate(11550, 10000), 15.5);
    assert.equal(calculatePremiumRate(8000, 10000), -20);
    assert.equal(calculatePremiumRate(8000, 0), null);
    assert.equal(calculatePremiumRate(8000, null), null);
  });

  it('calculates Gundam yen multiplier with boundary validation', () => {
    assert.equal(calculateYenMultiplier(21900, 4500), 4.9);
    assert.equal(calculateYenMultiplier(20000, 4000), 5);
    assert.equal(calculateYenMultiplier(0, 4500), 0);
    assert.equal(calculateYenMultiplier(21900, null), null);
    assert.equal(calculateYenMultiplier(21900, undefined), null);
    assert.equal(calculateYenMultiplier(21900, 0), null);
    assert.equal(calculateYenMultiplier(21900, -4500), null);
    assert.equal(calculateYenMultiplier(21900, Number.NaN), null);
    assert.equal(calculateYenMultiplier(21900, Number.POSITIVE_INFINITY), null);
    assert.equal(calculateYenMultiplier(-100, 4500), null);
    assert.equal(calculateYenMultiplier(Number.NaN, 4500), null);
    assert.equal(calculateYenMultiplier(Number.POSITIVE_INFINITY, 4500), null);
  });
});
