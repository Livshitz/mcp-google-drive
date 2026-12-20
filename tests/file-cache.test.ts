import { expect, test } from 'bun:test';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { FileCache } from '../src/mcp/file-cache.ts';

const cache = new FileCache(mkdtempSync(join(tmpdir(), 'mcp-gd-')));

test('a cut preview says it is cut; a complete one does not', () => {
    const rows = [['Item', 'Count'], ['Chairs', 7], ['Tables', 4]];
    const cut = cache.write('values', 'a', { valueRanges: [{ values: rows }] });
    expect(cut.preview.valueRanges[0].values).toHaveLength(2);
    expect(cut.previewTruncated).toContain('Read `file`');
    expect(cache.read(cut.file).previewTruncated).toBe(cut.previewTruncated);
    expect(cache.write('values', 'b', { valueRanges: [{ values: rows.slice(0, 2) }] })).not.toHaveProperty('previewTruncated');
});
