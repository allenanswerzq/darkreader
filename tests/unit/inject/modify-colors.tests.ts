import {DEFAULT_THEME} from '../../../src/defaults';
import type {Theme} from '../../../src/definitions';
import {
    blendsWithPageSurface,
    clearColorModificationCache,
    modifyBackgroundColor,
    modifyBorderColor,
    modifyForegroundColor,
    modifyGradientColor,
    modifyShadowColor,
    setDarkPageSurface,
} from '../../../src/inject/dynamic-theme/modify-colors';
import {parse, rgbToHSL} from '../../../src/utils/color';

function makeTheme(overrides: Partial<Theme>): Theme {
    return {
        ...DEFAULT_THEME,
        ...overrides,
    };
}

function toHSL(color: string) {
    const rgb = parse(color);
    expect(rgb).not.toBeNull();
    return rgbToHSL(rgb!);
}

function chromaOf(color: string): number {
    const {s, l} = toHSL(color);
    return (1 - Math.abs(2 * l - 1)) * s;
}

function hueDistance(a: number, b: number): number {
    const diff = Math.abs(a - b) % 360;
    return diff > 180 ? 360 - diff : diff;
}

const CUMULUS = makeTheme({
    mode: 1,
    darkSchemeBackgroundColor: '#193e58',
    darkSchemeTextColor: '#eee2cc',
});

const CATPPUCCIN = makeTheme({
    mode: 1,
    darkSchemeBackgroundColor: '#1e1e2e',
    darkSchemeTextColor: '#cdd6f4',
});

const NORD = makeTheme({
    mode: 1,
    darkSchemeBackgroundColor: '#2e3440',
    darkSchemeTextColor: '#d8dee9',
});

const ETHEREAL = makeTheme({
    mode: 1,
    darkSchemeBackgroundColor: '#060b1e',
    darkSchemeTextColor: '#ffcead',
});

const HACKERMAN = makeTheme({
    mode: 1,
    darkSchemeBackgroundColor: '#0b0c16',
    darkSchemeTextColor: '#ddf7ff',
});

const BREAKING_BAD = makeTheme({
    mode: 1,
    darkSchemeBackgroundColor: '#022f31',
    darkSchemeTextColor: '#ffe26a',
});

const FLEXOKI_LIGHT = makeTheme({
    mode: 0,
    lightSchemeBackgroundColor: '#fffcf0',
    lightSchemeTextColor: '#100f0f',
});

const ROSE_PINE_LIGHT = makeTheme({
    mode: 0,
    lightSchemeBackgroundColor: '#faf4ed',
    lightSchemeTextColor: '#575279',
});

beforeEach(() => {
    clearColorModificationCache();
});

describe('Theme-faithful color modification', () => {
    test('anchors opaque dark canvases to theme background and steps elevated surfaces upward', () => {
        for (const theme of [CUMULUS, CATPPUCCIN, NORD, ETHEREAL]) {
            const white = modifyBackgroundColor(parse('#ffffff')!, theme, false);
            const black = modifyBackgroundColor(parse('#000000')!, theme, false);
            expect(white).toBe(theme.darkSchemeBackgroundColor);
            expect(black).toBe(theme.darkSchemeBackgroundColor);

            const ladder = ['#000000', '#0e1113', '#16181c', '#212121', '#2a3236', '#808080'].map((hex) =>
                toHSL(modifyBackgroundColor(parse(hex)!, theme, false)).l,
            );
            for (let i = 1; i < ladder.length; i++) {
                expect(ladder[i]).toBeGreaterThan(ladder[i - 1]);
            }
        }
    });

    test('maps low-chroma near-black and near-white neutral slates to the theme hue while preserving semantic colors', () => {
        const poleHue = toHSL(CUMULUS.darkSchemeBackgroundColor).h;
        for (const neutralHex of ['#0e1113', '#181c1f', '#2a3236', '#16181c', '#f3f5f6', '#eff3f4', '#f7f9fa', '#f6f8fa', '#faf8f5']) {
            const mapped = modifyBackgroundColor(parse(neutralHex)!, CUMULUS, false);
            expect(hueDistance(toHSL(mapped).h, poleHue)).toBeLessThan(8);
        }

        // Semantic diff/status backgrounds retain their distinct hues.
        expect(hueDistance(toHSL(modifyBackgroundColor(parse('#e6ffec')!, CUMULUS, false)).h, 145)).toBeLessThan(20);
        expect(hueDistance(toHSL(modifyBackgroundColor(parse('#ffebe9')!, CUMULUS, false)).h, 5)).toBeLessThan(20);
        expect(hueDistance(toHSL(modifyBackgroundColor(parse('#12261e')!, CUMULUS, false)).h, 156)).toBeLessThan(20);
        expect(hueDistance(toHSL(modifyBackgroundColor(parse('#1f883d')!, CUMULUS, false)).h, 137)).toBeLessThan(15);
        expect(hueDistance(toHSL(modifyBackgroundColor(parse('#f4212e')!, CUMULUS, false)).h, 356)).toBeLessThan(15);
    });

    describe('Sites that are dark already', () => {
        const setPage = (hex: string) => setDarkPageSurface(toHSL(hex));
        const themes = [CUMULUS, CATPPUCCIN, NORD, ETHEREAL, HACKERMAN, BREAKING_BAD];

        afterEach(() => setDarkPageSurface(null));

        test('maps the page background to the theme background', () => {
            for (const theme of themes) {
                const poleL = toHSL(theme.darkSchemeBackgroundColor).l;
                for (const page of ['#000000', '#0f0f0f', '#1e222d', '#0f172a', '#36393f']) {
                    setPage(page);
                    expect(Math.abs(toHSL(modifyBackgroundColor(parse(page)!, theme, false)).l - poleL)).toBeLessThan(0.01);
                }
            }
        });

        test('keeps surfaces of the page distinct and in the same order', () => {
            for (const theme of themes) {
                // Tailwind slate, financialjuice.com, neutral grays
                for (const [page, ...surfaces] of [['#0f172a', '#1e293b', '#334155'], ['#1e222d', '#242d38'], ['#0f0f0f', '#1f1f1f', '#2e2e2e', '#575757']]) {
                    setPage(page);
                    let prevL = toHSL(modifyBackgroundColor(parse(page)!, theme, false)).l;
                    for (const surface of surfaces) {
                        const {l} = toHSL(modifyBackgroundColor(parse(surface)!, theme, false));
                        expect(l).toBeGreaterThan(prevL + 0.015);
                        prevL = l;
                    }
                }
                setPage('#1e222d');
                const {l} = toHSL(modifyBackgroundColor(parse('#0b0d12')!, theme, false));
                expect(l).toBeLessThan(toHSL(theme.darkSchemeBackgroundColor).l);
            }
        });

        test('replaces the tint of the page but keeps accent colors', () => {
            setPage('#0f172a');
            for (const theme of [CUMULUS, BREAKING_BAD]) {
                const poleHue = toHSL(theme.darkSchemeBackgroundColor).h;
                for (const surface of ['#0f172a', '#1e293b', '#334155']) {
                    expect(hueDistance(toHSL(modifyBackgroundColor(parse(surface)!, theme, false)).h, poleHue)).toBeLessThan(8);
                }
            }
            for (const accent of ['#1e3a8a', '#7f1d1d', '#14532d']) {
                const modified = toHSL(modifyBackgroundColor(parse(accent)!, BREAKING_BAD, false));
                expect(hueDistance(modified.h, toHSL(accent).h)).toBeLessThan(8);
            }
        });

        test('keeps text readable on every surface and overlays dark', () => {
            for (const theme of themes) {
                setPage('#0f0f0f');
                const text = toHSL(modifyForegroundColor(parse('#dbdbdb')!, theme, false)).l;
                for (const surface of ['#0f0f0f', '#2e2e2e', '#4a4a4a', '#7a7a7a', '#ffffff']) {
                    expect(text - toHSL(modifyBackgroundColor(parse(surface)!, theme, false)).l).toBeGreaterThan(0.2);
                }
                expect(toHSL(modifyBackgroundColor(parse('rgba(0, 0, 0, 0.5)')!, theme, false)).l).toBeLessThan(0.01);
            }
        });

        test('keeps a see-through page color as the page color, but not a scrim', () => {
            for (const theme of themes) {
                const pole = toHSL(theme.darkSchemeBackgroundColor);
                // The sticky header of x.com, then the same on tinted and gray pages
                for (const [page, header] of [['#000000', 'rgba(0, 0, 0, 0.65)'], ['#0d1117', 'rgba(13, 17, 23, 0.5)'], ['#1e222d', 'rgba(30, 34, 45, 0.8)']]) {
                    setPage(page);
                    const modified = toHSL(modifyBackgroundColor(parse(header)!, theme, false));
                    expect(Math.abs(modified.l - pole.l)).toBeLessThan(0.01);
                    expect(modified.a).toBeCloseTo(parse(header)!.a!, 2);
                }
                for (const page of ['#0d1117', '#1e222d', '#121212']) {
                    setPage(page);
                    expect(toHSL(modifyBackgroundColor(parse('rgba(0, 0, 0, 0.65)')!, theme, false)).l).toBeLessThan(0.01);
                }
                setPage('#000000');
                expect(toHSL(modifyShadowColor(parse('rgba(0, 0, 0, 0.5)')!, theme, false)).l).toBeLessThan(0.01);
            }
        });

        test('tells surface colors from text colors', () => {
            expect(blendsWithPageSurface(parse('rgba(255, 255, 255, 0.5)')!)).toBe(true);
            expect(blendsWithPageSurface(parse('rgba(0, 0, 0, 0.5)')!)).toBe(false);
            setPage('#0f0f0f');
            expect(blendsWithPageSurface(parse('rgba(255, 255, 255, 0.5)')!)).toBe(false);
            expect(blendsWithPageSurface(parse('rgba(0, 0, 0, 0.5)')!)).toBe(true);
        });
    });

    test('clamps neutral chroma so tinted theme poles never oversaturate muted text, surfaces, or borders', () => {
        for (const theme of [CUMULUS, CATPPUCCIN, ETHEREAL, HACKERMAN, BREAKING_BAD]) {
            const bgPoleChroma = chromaOf(theme.darkSchemeBackgroundColor);
            const fgPoleChroma = chromaOf(theme.darkSchemeTextColor);

            for (const bgHex of ['#e6e6e6', '#808080', '#212121', '#2a3236']) {
                const mapped = modifyBackgroundColor(parse(bgHex)!, theme, false);
                expect(chromaOf(mapped)).toBeLessThanOrEqual(bgPoleChroma + 0.02);
            }

            for (const fgHex of ['#59636e', '#71767b', '#808080', '#999999', '#f6f8fa']) {
                const mapped = modifyForegroundColor(parse(fgHex)!, theme, false);
                expect(chromaOf(mapped)).toBeLessThanOrEqual(fgPoleChroma + 0.02);
            }

            const bgPoleHue = toHSL(theme.darkSchemeBackgroundColor).h;
            const bgPoleL = toHSL(theme.darkSchemeBackgroundColor).l;
            for (const bdHex of ['#d1d9e0', '#808080', '#4c4c4c', '#404040', '#2c2c2d']) {
                const mapped = modifyBorderColor(parse(bdHex)!, theme, false);
                const hsl = toHSL(mapped);
                expect(chromaOf(mapped)).toBeLessThanOrEqual(bgPoleChroma + 0.02);
                expect(hsl.l).toBeGreaterThan(bgPoleL + 0.05);
                if (bgPoleChroma > 0.02) {
                    expect(hueDistance(hsl.h, bgPoleHue)).toBeLessThan(10);
                }
            }
        }
    });

    test('preserves dark scrims, shadows, and gradients while lifting translucent white tints and dark-mode hairlines', () => {
        // Low/medium-alpha dark scrims stay deep dark; near-opaque frosted dark surfaces anchor to theme bg.
        const darkScrim = toHSL(modifyBackgroundColor(parse('rgba(0, 0, 0, 0.5)')!, CUMULUS, false));
        expect(darkScrim.l).toBeLessThan(0.05);
        expect(darkScrim.a).toBeCloseTo(0.5, 2);

        const frostedDark = toHSL(modifyBackgroundColor(parse('rgba(0, 0, 0, 0.9)')!, CUMULUS, false));
        expect(frostedDark.l).toBeCloseTo(toHSL(CUMULUS.darkSchemeBackgroundColor).l, 2);

        // Shadows stay deep dark even when opaque.
        const opaqueShadow = toHSL(modifyShadowColor(parse('#000000')!, CUMULUS, false));
        expect(opaqueShadow.l).toBeLessThan(0.05);

        // Low-alpha white bg tints lift toward foreground so dark-site search pills/hovers stay visible,
        // while high-alpha frosted white headers and gradient stops anchor to dark theme bg.
        const searchPill = toHSL(modifyBackgroundColor(parse('rgba(255, 255, 255, 0.08)')!, CATPPUCCIN, false));
        expect(searchPill.l).toBeGreaterThan(0.75);

        const frostedLightHeader = toHSL(modifyBackgroundColor(parse('rgba(255, 255, 255, 0.85)')!, CATPPUCCIN, false));
        expect(frostedLightHeader.l).toBeCloseTo(toHSL(CATPPUCCIN.darkSchemeBackgroundColor).l, 2);

        const gradientStop = toHSL(modifyGradientColor(parse('rgba(255, 255, 255, 0.2)')!, CATPPUCCIN, false));
        expect(gradientStop.l).toBeCloseTo(toHSL(CATPPUCCIN.darkSchemeBackgroundColor).l, 2);

        // Translucent white hairline borders remain visible light dividers on dark themes.
        const hairline = toHSL(modifyBorderColor(parse('rgba(255, 255, 255, 0.15)')!, CUMULUS, false));
        expect(hairline.l).toBeGreaterThan(0.75);
    });

    test('clamps neutral chroma on tinted light themes', () => {
        for (const theme of [FLEXOKI_LIGHT, ROSE_PINE_LIGHT]) {
            const bgPoleChroma = chromaOf(theme.lightSchemeBackgroundColor);
            const fgPoleChroma = chromaOf(theme.lightSchemeTextColor);
            const maxAllowed = Math.max(bgPoleChroma, fgPoleChroma) + 0.02;

            for (const hex of ['#f3f5f6', '#d1d9e0', '#999999', '#666666', '#212121']) {
                const mapped = modifyBackgroundColor(parse(hex)!, theme, false);
                expect(chromaOf(mapped)).toBeLessThanOrEqual(maxAllowed);
            }
        }
    });
});
