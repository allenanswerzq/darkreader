import {DEFAULT_THEME} from '../../../src/defaults';
import type {Theme} from '../../../src/definitions';
import {
    buildDocumentMatrixValues,
    buildWhitePhotoTableValues,
    classifyImagePixels,
    getImageSoftenCSS,
    getShadowImageSoftenCSS,
    isLightBackdrop,
} from '../../../src/inject/dynamic-theme/image-soften-core';
import {parse, rgbToHSL} from '../../../src/utils/color';

function makeTheme(overrides: Partial<Theme>): Theme {
    return {
        ...DEFAULT_THEME,
        ...overrides,
    };
}

function applySVGMatrix(valuesStr: string, rgb: [number, number, number]): [number, number, number] {
    const m = valuesStr.split(/\s+/).map(Number);
    const [r, g, b] = rgb.map((c) => c / 255);
    const outR = m[0] * r + m[1] * g + m[2] * b + m[4];
    const outG = m[5] * r + m[6] * g + m[7] * b + m[9];
    const outB = m[10] * r + m[11] * g + m[12] * b + m[14];
    return [outR, outG, outB].map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255)) as [number, number, number];
}

function hueDistance(a: number, b: number): number {
    const diff = Math.abs(a - b) % 360;
    return diff > 180 ? 360 - diff : diff;
}

function makeBuffer(width: number, height: number, fill: [number, number, number, number]): Uint8ClampedArray {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
        const p = i * 4;
        data[p] = fill[0];
        data[p + 1] = fill[1];
        data[p + 2] = fill[2];
        data[p + 3] = fill[3];
    }
    return data;
}

function setPixel(data: Uint8ClampedArray, width: number, x: number, y: number, rgba: [number, number, number, number]): void {
    const p = (y * width + x) * 4;
    data[p] = rgba[0];
    data[p + 1] = rgba[1];
    data[p + 2] = rgba[2];
    data[p + 3] = rgba[3];
}

const CATPPUCCIN = makeTheme({
    mode: 1,
    darkSchemeBackgroundColor: '#1e1e2e',
    darkSchemeTextColor: '#cdd6f4',
});

const CUMULUS = makeTheme({
    mode: 1,
    darkSchemeBackgroundColor: '#193e58',
    darkSchemeTextColor: '#eee2cc',
});

const BREAKING_BAD = makeTheme({
    mode: 1,
    darkSchemeBackgroundColor: '#022f31',
    darkSchemeTextColor: '#ffe26a',
});

const ETHEREAL = makeTheme({
    mode: 1,
    darkSchemeBackgroundColor: '#060b1e',
    darkSchemeTextColor: '#ffcead',
});

const LIGHT_THEME = makeTheme({
    mode: 0,
    lightSchemeBackgroundColor: '#fffcf0',
    lightSchemeTextColor: '#100f0f',
});

describe('Omarchy image softening filters', () => {
    test('document matrix maps white to theme background, black to theme foreground, and preserves accent hues', () => {
        for (const theme of [CATPPUCCIN, CUMULUS, BREAKING_BAD, ETHEREAL]) {
            const matrix = buildDocumentMatrixValues(theme);
            const bg = parse(theme.darkSchemeBackgroundColor)!;
            const fg = parse(theme.darkSchemeTextColor)!;

            const mappedWhite = applySVGMatrix(matrix, [255, 255, 255]);
            const mappedBlack = applySVGMatrix(matrix, [0, 0, 0]);
            const mappedMid = applySVGMatrix(matrix, [128, 128, 128]);

            expect(Math.abs(mappedWhite[0] - bg.r)).toBeLessThanOrEqual(1);
            expect(Math.abs(mappedWhite[1] - bg.g)).toBeLessThanOrEqual(1);
            expect(Math.abs(mappedWhite[2] - bg.b)).toBeLessThanOrEqual(1);

            expect(Math.abs(mappedBlack[0] - fg.r)).toBeLessThanOrEqual(1);
            expect(Math.abs(mappedBlack[1] - fg.g)).toBeLessThanOrEqual(1);
            expect(Math.abs(mappedBlack[2] - fg.b)).toBeLessThanOrEqual(1);

            expect(Math.abs(mappedMid[0] - Math.round((bg.r + fg.r) / 2))).toBeLessThanOrEqual(2);
            expect(Math.abs(mappedMid[1] - Math.round((bg.g + fg.g) / 2))).toBeLessThanOrEqual(2);
            expect(Math.abs(mappedMid[2] - Math.round((bg.b + fg.b) / 2))).toBeLessThanOrEqual(2);

            // Even on strongly tinted themes like Breaking Bad, primary blue/red/green chart lines stay their hue.
            const [br, bgC, bb] = applySVGMatrix(matrix, [0, 0, 255]);
            expect(hueDistance(rgbToHSL({r: br, g: bgC, b: bb}).h, 240)).toBeLessThan(20);

            const [rr, rg, rb] = applySVGMatrix(matrix, [255, 0, 0]);
            expect(hueDistance(rgbToHSL({r: rr, g: rg, b: rb}).h, 0)).toBeLessThan(20);

            const [gr, gg, gb] = applySVGMatrix(matrix, [0, 200, 0]);
            expect(hueDistance(rgbToHSL({r: gr, g: gg, b: gb}).h, 120)).toBeLessThan(30);
        }
    });

    test('white-photo transfer table preserves dark shadows, rolls off highlights monotonically, and keeps tint subtle', () => {
        for (const theme of [CATPPUCCIN, CUMULUS, BREAKING_BAD, ETHEREAL]) {
            const tables = buildWhitePhotoTableValues(theme);
            for (const channelStr of [tables.r, tables.g, tables.b]) {
                const vals = channelStr.split(' ').map(Number);
                expect(vals.length).toBe(17);
                expect(vals[0]).toBe(0);
                // Quarter-tone shadow stays almost untouched (>= 0.24 vs 0.25 input).
                expect(vals[4]).toBeGreaterThanOrEqual(0.24);
                // Pure white rolls off gently into the [0.68, 0.82] matte paper band.
                expect(vals[16]).toBeGreaterThanOrEqual(0.68);
                expect(vals[16]).toBeLessThanOrEqual(0.82);
                // Strictly monotonic across all stops.
                for (let i = 1; i < vals.length; i++) {
                    expect(vals[i]).toBeGreaterThan(vals[i - 1]);
                }
            }
            // Channel spread stays subtle even on strongly tinted foregrounds.
            const maxCeil = Math.max(...tables.ceilings);
            const minCeil = Math.min(...tables.ceilings);
            expect(maxCeil - minCeil).toBeLessThanOrEqual(0.071);
        }
    });

    test('CSS rules disable cleanly in light mode and reference revisioned filter IDs in dark mode', () => {
        expect(getImageSoftenCSS(LIGHT_THEME, 1)).toBe('');
        expect(getShadowImageSoftenCSS(LIGHT_THEME)).toBe('');

        const darkCSS = getImageSoftenCSS(CATPPUCCIN, 3);
        expect(darkCSS).toContain('#darkreader-img-photo-3');
        expect(darkCSS).toContain('#darkreader-img-doc-3');
        expect(getShadowImageSoftenCSS(CATPPUCCIN)).toContain('brightness(');
    });
});

describe('White-background image pixel classifier', () => {
    test('ignores tiny icons, thin dividers, dark scenes, outdoor photos, overcast skies, and transparent cutouts', () => {
        const tinyWhite = makeBuffer(24, 24, [255, 255, 255, 255]);
        expect(classifyImagePixels(tinyWhite, 24, 24, 24, 24)).toBe('none');

        const thinDivider = makeBuffer(32, 4, [255, 255, 255, 255]);
        expect(classifyImagePixels(thinDivider, 32, 4, 400, 8)).toBe('none');

        const darkScene = makeBuffer(32, 32, [28, 32, 40, 255]);
        expect(classifyImagePixels(darkScene, 32, 32, 640, 480)).toBe('none');

        // Outdoor landscape: blue sky top half, green/brown ground bottom half.
        const outdoor = makeBuffer(32, 32, [70, 110, 60, 255]);
        for (let y = 0; y < 16; y++) {
            for (let x = 0; x < 32; x++) {
                setPixel(outdoor, 32, x, y, [130, 185, 245, 255]);
            }
        }
        expect(classifyImagePixels(outdoor, 32, 32, 800, 600)).toBe('none');

        // Overcast white sky on top 40%, dark landscape on bottom 60%.
        const overcast = makeBuffer(32, 32, [55, 65, 50, 255]);
        for (let y = 0; y < 12; y++) {
            for (let x = 0; x < 32; x++) {
                setPixel(overcast, 32, x, y, [242, 244, 246, 255]);
            }
        }
        expect(classifyImagePixels(overcast, 32, 32, 800, 600)).toBe('none');

        // Transparent PNG logo/cutout.
        const transparent = makeBuffer(32, 32, [0, 0, 0, 0]);
        for (let y = 8; y < 24; y++) {
            for (let x = 8; x < 24; x++) {
                setPixel(transparent, 32, x, y, [255, 255, 255, 255]);
            }
        }
        expect(classifyImagePixels(transparent, 32, 32, 256, 256)).toBe('none');
    });

    test('classifies white-background math formulas, bar charts with flat colors, and framed light docs as document', () => {
        // Narrow math formula PNG (160x24 -> 32x6): white paper + dark ink strokes.
        const formula = makeBuffer(32, 6, [255, 255, 255, 255]);
        for (let x = 3; x < 29; x += 3) {
            setPixel(formula, 32, x, 2, [20, 20, 20, 255]);
            setPixel(formula, 32, x, 3, [20, 20, 20, 255]);
        }
        expect(classifyImagePixels(formula, 32, 6, 160, 24)).toBe('document');

        // Bar chart on white with 3 flat colored bars + slight +/-3 JPEG noise and dark axes.
        const chart = makeBuffer(32, 32, [254, 254, 254, 255]);
        for (let y = 4; y < 28; y++) {
            setPixel(chart, 32, 4, y, [40, 40, 40, 255]);
        }
        for (let x = 4; x < 28; x++) {
            setPixel(chart, 32, x, 27, [40, 40, 40, 255]);
        }
        const bars: Array<{x0: number; y0: number; color: [number, number, number]}> = [
            {x0: 7, y0: 14, color: [31, 119, 180]},
            {x0: 14, y0: 9, color: [255, 127, 14]},
            {x0: 21, y0: 17, color: [44, 160, 44]},
        ];
        for (const bar of bars) {
            for (let y = bar.y0; y < 27; y++) {
                for (let x = bar.x0; x < bar.x0 + 4; x++) {
                    const jitter = ((x + y) % 3) - 1;
                    setPixel(chart, 32, x, y, [bar.color[0] + jitter, bar.color[1] + jitter, bar.color[2] + jitter, 255]);
                }
            }
        }
        expect(classifyImagePixels(chart, 32, 32, 800, 600)).toBe('document');

        // Framed light-mode document screenshot (dark window border around white text page).
        const framedDoc = makeBuffer(32, 32, [255, 255, 255, 255]);
        for (let x = 0; x < 32; x++) {
            setPixel(framedDoc, 32, x, 0, [45, 45, 50, 255]);
            setPixel(framedDoc, 32, x, 1, [45, 45, 50, 255]);
            setPixel(framedDoc, 32, x, 31, [45, 45, 50, 255]);
        }
        for (let y = 0; y < 32; y++) {
            setPixel(framedDoc, 32, 0, y, [45, 45, 50, 255]);
            setPixel(framedDoc, 32, 31, y, [45, 45, 50, 255]);
        }
        for (let y = 5; y < 28; y += 3) {
            for (let x = 4; x < 24; x += 2) {
                setPixel(framedDoc, 32, x, y, [30, 30, 35, 255]);
            }
        }
        expect(classifyImagePixels(framedDoc, 32, 32, 1200, 900)).toBe('document');
    });

    test('classifies color product shots, portraits, and B&W portraits on white as white-photo (never document)', () => {
        // Color product photo on white studio backdrop: shaded 3D object in center.
        const product = makeBuffer(32, 32, [255, 255, 255, 255]);
        for (let y = 6; y < 26; y++) {
            for (let x = 6; x < 26; x++) {
                const dx = (x - 16) / 10;
                const dy = (y - 16) / 10;
                if (dx * dx + dy * dy <= 1) {
                    const shade = Math.max(0, 1 - Math.sqrt((dx + 0.3) ** 2 + (dy + 0.3) ** 2) * 0.7);
                    setPixel(product, 32, x, y, [
                        Math.round(50 + 190 * shade),
                        Math.round(25 + 110 * shade),
                        Math.round(20 + 70 * shade),
                        255,
                    ]);
                }
            }
        }
        expect(classifyImagePixels(product, 32, 32, 600, 600)).toBe('white-photo');

        // B&W portrait photo on white backdrop (45% grayscale shaded subject, 0 chromatic bins).
        const bwPortrait = makeBuffer(32, 32, [250, 250, 250, 255]);
        for (let y = 8; y < 32; y++) {
            for (let x = 6; x < 26; x++) {
                const dx = (x - 16) / 10;
                const dy = (y - 18) / 12;
                if (dx * dx + dy * dy <= 1) {
                    const g = Math.round(45 + 165 * Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) * 0.85));
                    setPixel(bwPortrait, 32, x, y, [g, g, g, 255]);
                }
            }
        }
        expect(classifyImagePixels(bwPortrait, 32, 32, 600, 800)).toBe('white-photo');

        // Small B&W portrait on huge 80% white canvas must also stay white-photo.
        const smallBwPortrait = makeBuffer(32, 32, [255, 255, 255, 255]);
        for (let y = 10; y < 22; y++) {
            for (let x = 10; x < 22; x++) {
                const dx = (x - 16) / 6;
                const dy = (y - 16) / 6;
                if (dx * dx + dy * dy <= 1) {
                    const g = Math.round(40 + 170 * Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) * 0.9));
                    setPixel(smallBwPortrait, 32, x, y, [g, g, g, 255]);
                }
            }
        }
        expect(classifyImagePixels(smallBwPortrait, 32, 32, 800, 800)).toBe('white-photo');
    });
});

describe('Light backdrop check', () => {
    it('should find charts painted on a light background', () => {
        const light = makeBuffer(24, 24, [248, 248, 249, 255]);
        for (let y = 4; y < 20; y++) {
            for (let x = 2; x < 12; x++) {
                setPixel(light, 24, x, y, [242, 54, 69, 255]);
            }
        }
        expect(isLightBackdrop(light)).toBe(true);
        expect(isLightBackdrop(makeBuffer(24, 24, [16, 16, 16, 255]))).toBe(false);
    });

    it('should skip what is mostly transparent', () => {
        expect(isLightBackdrop(makeBuffer(24, 24, [255, 255, 255, 0]))).toBe(false);
    });
});
