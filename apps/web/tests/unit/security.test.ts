import { describe, expect, it } from 'vitest';
import {
  escapeZplFhValue,
  isDangerousSpreadsheetValue,
  neutralizeSpreadsheetCell,
  toSafeCsvRow,
  validateZplTemplate,
} from '../../src/services/security';
import {
  formatLocationPath,
  formatMoney,
  formatMoneyShort,
  formatNumber,
} from '../../src/services/format';

describe('spreadsheet injection guard', () => {
  it('neutralises cells starting with =, +, -, @', () => {
    expect(isDangerousSpreadsheetValue('=HYPERLINK("http://evil")')).toBe(true);
    expect(neutralizeSpreadsheetCell('=SUM(A1:A5)')).toBe("'=SUM(A1:A5)");
    expect(neutralizeSpreadsheetCell('+cmd|a')).toBe("'+cmd|a");
    expect(neutralizeSpreadsheetCell('-2+3')).toBe("'-2+3");
    expect(neutralizeSpreadsheetCell('@SUM(1,2)')).toBe("'@SUM(1,2)");
    expect(neutralizeSpreadsheetCell('Dell Latitude 7450')).toBe(
      'Dell Latitude 7450',
    );
  });

  it('produces safe CSV rows', () => {
    expect(toSafeCsvRow(['AST-000412', '=HYPERLINK("x")', 'Dubai, HQ'])).toBe(
      `AST-000412,"'=HYPERLINK(""x"")","Dubai, HQ"`,
    );
  });
});

describe('ZPL safety validator & escaper', () => {
  it('escapes ^, ~, and _ for ^FH', () => {
    expect(escapeZplFhValue('Test^XA~JR_1')).toBe('Test_5EXA_7EJR_5F1');
  });

  it('accepts safe ZPL template with ^FH and ^RFW for {{epc}}', () => {
    const safe = `^XA
^FO24,20^A0N,26,26^FH_^FD{{asset_name}}^FS
^RFW,H,2,12,1^FD{{epc}}^FS
^XZ`;
    const result = validateZplTemplate(safe);
    expect(result.valid).toBe(true);
    expect(result.forbiddenFound).toEqual([]);
  });

  it('rejects forbidden printer commands and unescaped placeholders', () => {
    const unsafe = `^XA
^JUS
^FO24,20^FD{{asset_name}}^FS
^FO24,60^FD{{epc}}^FS
^XZ`;
    const result = validateZplTemplate(unsafe);
    expect(result.valid).toBe(false);
    expect(result.forbiddenFound).toContain('^JU');
  });
});

describe('formatting helpers', () => {
  it('formats numbers, money and location paths per spec', () => {
    expect(formatNumber(1248560)).toBe('1,248,560');
    expect(formatMoney(5850)).toBe('AED 5,850.00');
    expect(formatMoneyShort(2100000)).toBe('AED 2.1M');
    expect(formatLocationPath(['Dubai HQ', 'Floor 3', 'IT Store'])).toBe(
      'Dubai HQ › Floor 3 › IT Store',
    );
  });
});
