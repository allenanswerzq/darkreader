import {findDarkPageSurface, findPageSurface} from '../../../src/inject/dynamic-theme/page-surface';
import type {RGBA} from '../../../src/utils/color';
import {parse, rgbToHexString} from '../../../src/utils/color';

const WHITE = '#ffffff';

function points(...groups: Array<[count: number, ...layers: string[]]>): RGBA[][] {
    return groups.flatMap(([count, ...layers]) => Array.from({length: count}, () => layers.map((color) => parse(color)!)));
}

function find(sample: RGBA[][], prev: string | null = null) {
    const color = findDarkPageSurface(sample, prev ? parse(prev) : null);
    return color && rgbToHexString(color);
}

describe('Page surface', () => {
    test('is not dark for light sites', () => {
        expect(find(points([20, WHITE]))).toBeNull();
        expect(find(points([12, WHITE, '#f8f9fa'], [8, WHITE, '#111827']))).toBeNull();
        expect(find(points([20, '#000000', WHITE]))).toBeNull();
        expect(find([])).toBeNull();
    });

    test('is not dark for a transparent frame with a dark element', () => {
        expect(find(points([16], [4, '#111827']))).toBeNull();
    });

    test('is what cards are placed on', () => {
        expect(find(points([7, WHITE, '#1e222d'], [13, WHITE, '#1e222d', '#242d38']))).toBe('#1e222d');
    });

    test('is not a background that is covered almost everywhere', () => {
        expect(find(points([1, WHITE, '#222222'], [19, WHITE, '#222222', '#0f0f0f']))).toBe('#0f0f0f');
        expect(find(points([20, WHITE, '#1a1a1a']))).toBe('#1a1a1a');
    });

    test('ignores translucent layers', () => {
        expect(find(points([20, WHITE, '#111111', 'rgba(255, 255, 255, 0.1)']))).toBe('#111111');
    });

    test('stays the same while it is still visible', () => {
        const scrolled = points([3, WHITE, '#1e222d'], [17, WHITE, '#1e222d', '#242d38']);
        expect(find(scrolled)).toBe('#242d38');
        expect(find(scrolled, '#1e222d')).toBe('#1e222d');
        expect(find(points([20, WHITE]), '#1e222d')).toBeNull();
    });

    test('is found on light sites as well', () => {
        const sample = points([10, WHITE], [10, WHITE, '#eeeeee']);
        expect(rgbToHexString(findPageSurface(sample, null)!)).toBe(WHITE);
    });
});
