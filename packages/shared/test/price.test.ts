import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CurrencyCode } from '@toy-price/api-types';
import {
  calculatePremiumRate,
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
});
