import {extendThemeCacheKeys, getBackgroundPoles, getTextPoles, modifyBgColorExtended, modifyFgColorExtended, modifyLightSchemeColorExtended} from '@plus/utils/theme';
import type {Theme} from '../../definitions';
import {applyColorMatrix, createFilterMatrix} from '../../generators/utils/matrix';
import type {ColorType} from '../../inject/dynamic-theme/palette';
import {getRegisteredColor, registerColor} from '../../inject/dynamic-theme/palette';
import type {RGBA, HSLA} from '../../utils/color';
import {parseToHSLWithCache, rgbToHSL, hslToRGB, rgbToString, rgbToHexString} from '../../utils/color';
import {scale} from '../../utils/math';


type HSLModifyFunction = ((hsl: HSLA) => HSLA) | ((hsl: HSLA, pole: HSLA) => HSLA) | ((hsl: HSLA, pole: HSLA, anotherPole: HSLA) => HSLA);

declare const __PLUS__: boolean;

function getBgPole(theme: Theme) {
    const isDarkScheme = theme.mode === 1;
    const prop: keyof Theme = isDarkScheme ? 'darkSchemeBackgroundColor' : 'lightSchemeBackgroundColor';
    return theme[prop];
}

function getFgPole(theme: Theme) {
    const isDarkScheme = theme.mode === 1;
    const prop: keyof Theme = isDarkScheme ? 'darkSchemeTextColor' : 'lightSchemeTextColor';
    return theme[prop];
}

const colorModificationCache = new Map<HSLModifyFunction, Map<string, string>>();

export function clearColorModificationCache(): void {
    colorModificationCache.clear();
}

// The page's own background, when the site is dark already.
// Its other surfaces keep their distance from that color.
let darkPageSurface: HSLA | null = null;

export function setDarkPageSurface(surface: HSLA | null): void {
    darkPageSurface = surface;
}

export function getDarkPageSurfaceKey(): string {
    return darkPageSurface ? `${darkPageSurface.h},${darkPageSurface.s},${darkPageSurface.l}` : '';
}

const rgbCacheKeys: Array<keyof RGBA> = ['r', 'g', 'b', 'a'];

export const themeCacheKeys: Array<keyof Theme> = [
    'mode',
    'brightness',
    'contrast',
    'grayscale',
    'sepia',
    'darkSchemeBackgroundColor',
    'darkSchemeTextColor',
    'lightSchemeBackgroundColor',
    'lightSchemeTextColor',
];
extendThemeCacheKeys(themeCacheKeys);

function getCacheId(rgb: RGBA, theme: Theme, poleA?: string, poleB?: string): string {
    let resultId = '';
    rgbCacheKeys.forEach((key) => {
        resultId += `${rgb[key]};`;
    });
    themeCacheKeys.forEach((key) => {
        resultId += `${theme[key]};`;
    });
    resultId += `${poleA};${poleB};${getDarkPageSurfaceKey()}`;
    return resultId;
}

function modifyColorWithCache(rgb: RGBA, theme: Theme, modifyHSL: HSLModifyFunction, poleColor?: string, anotherPoleColor?: string): string {
    let fnCache: Map<string, string>;
    if (colorModificationCache.has(modifyHSL)) {
        fnCache = colorModificationCache.get(modifyHSL)!;
    } else {
        fnCache = new Map();
        colorModificationCache.set(modifyHSL, fnCache);
    }
    const id = getCacheId(rgb, theme, poleColor, anotherPoleColor);
    if (fnCache.has(id)) {
        return fnCache.get(id)!;
    }

    const hsl = rgbToHSL(rgb);
    const pole = poleColor == null ? null : parseToHSLWithCache(poleColor);
    const anotherPole = anotherPoleColor == null ? null : parseToHSLWithCache(anotherPoleColor);
    const modified = modifyHSL(hsl, pole!, anotherPole!);
    const {r, g, b, a} = hslToRGB(modified);
    const matrix = createFilterMatrix({...theme, mode: 0});
    const [rf, gf, bf] = applyColorMatrix([r, g, b], matrix);

    const color = (a === 1 ?
        rgbToHexString({r: rf, g: gf, b: bf}) :
        rgbToString({r: rf, g: gf, b: bf, a}));

    fnCache.set(id, color);
    return color;
}

function noopHSL(hsl: HSLA): HSLA {
    return hsl;
}

export function modifyColor(rgb: RGBA, theme: Theme): string {
    return modifyColorWithCache(rgb, theme, noopHSL);
}

function modifyAndRegisterColor(
    type: ColorType,
    rgb: RGBA,
    theme: Theme,
    modifier: (rgb: RGBA, theme: Theme) => string,
) {
    const registered = getRegisteredColor(type, rgb);
    if (registered) {
        return registered;
    }
    const value = modifier(rgb, theme);
    return registerColor(type, rgb, value);
}

const NEUTRAL_CHROMA_THRESHOLD = 0.06;

function getChroma(s: number, l: number): number {
    return (1 - Math.abs(2 * l - 1)) * s;
}

function isTintedLikePage(h: number, chroma: number): boolean {
    if (!darkPageSurface) {
        return false;
    }
    const hueDiff = Math.abs(h - darkPageSurface.h);
    const pageChroma = getChroma(darkPageSurface.s, darkPageSurface.l);
    return (
        pageChroma > 0.02 &&
        Math.min(hueDiff, 360 - hueDiff) < 30 &&
        chroma < 2 * pageChroma + NEUTRAL_CHROMA_THRESHOLD
    );
}

function clampPoleSaturation(pole: HSLA, lx: number): number {
    if (pole.s === 0) {
        return 0;
    }
    const maxChromaAtTarget = 1 - Math.abs(2 * lx - 1);
    if (maxChromaAtTarget <= 0) {
        return 0;
    }
    const poleChroma = getChroma(pole.s, pole.l);
    return Math.min(pole.s, poleChroma / maxChromaAtTarget);
}

function modifyLightSchemeColor(rgb: RGBA, theme: Theme): string {
    const poleBg = getBgPole(theme);
    const poleFg = getFgPole(theme);
    return modifyColorWithCache(rgb, theme, modifyLightModeHSL, poleFg, poleBg);
}

function modifyLightModeHSL({h, s, l, a = 1}: HSLA, poleFg: HSLA, poleBg: HSLA): HSLA {
    const isDark = l < 0.5;
    const chroma = getChroma(s, l);
    let isNeutral: boolean;
    if (isDark) {
        isNeutral = l < 0.2 || s < 0.12 || chroma < NEUTRAL_CHROMA_THRESHOLD;
    } else {
        const isBlue = h > 200 && h < 280;
        isNeutral = s < 0.24 || chroma < NEUTRAL_CHROMA_THRESHOLD || (l > 0.8 && isBlue);
    }

    const lx = scale(l, 0, 1, poleFg.l, poleBg.l);

    if (isNeutral) {
        const pole = isDark ? poleFg : poleBg;
        return {h: pole.h, s: clampPoleSaturation(pole, lx), l: lx, a};
    }

    return {h, s, l: lx, a};
}

const MAX_BG_LIGHTNESS = 0.4;

function getMaxBgLightness(pole: HSLA): number {
    return Math.min(0.6, Math.max(MAX_BG_LIGHTNESS, pole.l + 0.15));
}

function getDarkBgAnchorLightness(pole: HSLA, alpha = 1): number {
    if (alpha >= 0.85) {
        return pole.l;
    }
    if (alpha <= 0.65) {
        return 0;
    }
    return scale(alpha, 0.65, 0.85, 0, pole.l);
}

const PAGE_SURFACE_LIFT = 1.25;
const DEEPEST_SURFACE_RATIO = 0.55;
// Translucent colors that are darker than the page by this much
// are meant to dim it, like the backdrops of dialogs.
const SCRIM_DEPTH = 0.02;

function getDarkSurfaceLightness(l: number, a: number, pole: HSLA): number {
    const maxBgL = getMaxBgLightness(pole);
    const fromBlack = scale(l, 0, 0.5, getDarkBgAnchorLightness(pole, a), maxBgL);
    if (!darkPageSurface) {
        return fromBlack;
    }

    const lift = l - darkPageSurface.l;
    if (lift < 0) {
        const belowPage = scale(l, 0, darkPageSurface.l, pole.l * DEEPEST_SURFACE_RATIO, pole.l);
        const isTranslucent = a < 0.85;
        return isTranslucent ? scale(Math.max(lift, -SCRIM_DEPTH), -SCRIM_DEPTH, 0, fromBlack, belowPage) : belowPage;
    }

    // Colors close to the page stay as distinct as they were,
    // brighter ones level off before text becomes hard to read.
    // A see-through page color, as sticky headers have, stays the page color.
    const range = maxBgL - pole.l;
    return pole.l + range * (1 - Math.exp(-lift * PAGE_SURFACE_LIFT / range));
}

function modifySurfaceHSL({h, s, l, a = 1}: HSLA, pole: HSLA, poleFg?: HSLA): HSLA {
    const isDark = l < 0.5;
    const isBlue = h > 200 && h < 280;
    const chroma = getChroma(s, l);
    const isNeutral = s < 0.12 || chroma < NEUTRAL_CHROMA_THRESHOLD || (l > 0.8 && isBlue) || (isDark && isTintedLikePage(h, chroma));
    const maxBgL = getMaxBgLightness(pole);
    if (isDark) {
        const lx = getDarkSurfaceLightness(l, a, pole);
        if (isNeutral) {
            return {h: pole.h, s: clampPoleSaturation(pole, lx), l: lx, a};
        }
        return {h, s, l: lx, a};
    }

    if (poleFg && isNeutral && l > 0.8 && a > 0 && a < 0.45) {
        const lift = a <= 0.3 ? 1 : scale(a, 0.3, 0.45, 1, 0);
        const baseLx = scale(l, 0.5, 1, maxBgL, pole.l);
        const lx = scale(lift, 0, 1, baseLx, poleFg.l);
        const tintPole = lift >= 0.5 ? poleFg : pole;
        return {h: tintPole.h, s: clampPoleSaturation(tintPole, lx), l: lx, a};
    }

    let lx = scale(l, 0.5, 1, maxBgL, pole.l);

    if (isNeutral) {
        return {h: pole.h, s: clampPoleSaturation(pole, lx), l: lx, a};
    }

    let hx = h;
    const isYellow = h > 60 && h < 180;
    if (isYellow) {
        const isCloserToGreen = h > 120;
        if (isCloserToGreen) {
            hx = scale(h, 120, 180, 135, 180);
        } else {
            hx = scale(h, 60, 120, 60, 105);
        }
    }

    // Lower the lightness, if the resulting
    // hue is in lower yellow spectrum.
    if (hx > 40 && hx < 80) {
        lx *= 0.75;
    }

    return {h: hx, s, l: lx, a};
}

function modifyBgHSL(hsl: HSLA, poleBg: HSLA, poleFg: HSLA): HSLA {
    return modifySurfaceHSL(hsl, poleBg, poleFg);
}

function modifyGradientHSL(hsl: HSLA, poleBg: HSLA): HSLA {
    return modifySurfaceHSL(hsl, poleBg);
}

function modifyShadowHSL(hsl: HSLA, poleBg: HSLA, poleFg: HSLA): HSLA {
    const {h, s, l, a = 1} = hsl;
    if (l < 0.5) {
        const chroma = getChroma(s, l);
        const isNeutral = s < 0.12 || chroma < NEUTRAL_CHROMA_THRESHOLD;
        const lx = scale(l, 0, 0.5, 0, Math.min(poleBg.l, 0.25));
        if (isNeutral) {
            return {h: poleBg.h, s: clampPoleSaturation(poleBg, lx), l: lx, a};
        }
        return {h, s, l: lx, a};
    }
    return modifySurfaceHSL(hsl, poleBg, poleFg);
}

/**
 * Tells if a color is so close to the page background,
 * that it could not have been meant for text.
 */
export function blendsWithPageSurface(rgb: RGBA): boolean {
    const {l} = rgbToHSL(rgb);
    return darkPageSurface ? l < darkPageSurface.l + 0.15 : l > 0.85;
}

function _modifyBackgroundColor(rgb: RGBA, theme: Theme) {
    if (theme.mode === 0) {
        if (__PLUS__) {
            const poles = getBackgroundPoles(theme);
            return modifyColorWithCache(rgb, theme, modifyLightSchemeColorExtended, poles[0], poles[1]);
        }
        return modifyLightSchemeColor(rgb, theme);
    }
    if (__PLUS__) {
        const poles = getBackgroundPoles(theme);
        return modifyColorWithCache(rgb, theme, modifyBgColorExtended, poles[0], poles[1]);
    }
    const poleBg = getBgPole(theme);
    const poleFg = getFgPole(theme);
    return modifyColorWithCache(rgb, theme, modifyBgHSL, poleBg, poleFg);
}

export function modifyBackgroundColor(rgb: RGBA, theme: Theme, shouldRegisterColorVariable = true): string {
    if (!shouldRegisterColorVariable) {
        return _modifyBackgroundColor(rgb, theme);
    }
    return modifyAndRegisterColor('background', rgb, theme, _modifyBackgroundColor);
}

const MIN_FG_LIGHTNESS = 0.55;

function modifyBlueFgHue(hue: number): number {
    return scale(hue, 205, 245, 205, 220);
}

function modifyFgHSL({h, s, l, a = 1}: HSLA, pole: HSLA, poleBg: HSLA): HSLA {
    const isLight = l > 0.5;
    const chroma = getChroma(s, l);
    const isNeutral = l < 0.2 || s < 0.24 || chroma < NEUTRAL_CHROMA_THRESHOLD;
    const isBlue = !isNeutral && h > 205 && h < 245;
    const minFgL = Math.min(pole.l, Math.max(MIN_FG_LIGHTNESS, poleBg.l + 0.36));
    if (isLight) {
        const lx = scale(l, 0.5, 1, minFgL, pole.l);
        if (isNeutral) {
            return {h: pole.h, s: clampPoleSaturation(pole, lx), l: lx, a};
        }
        let hx = h;
        if (isBlue) {
            hx = modifyBlueFgHue(h);
        }
        return {h: hx, s, l: lx, a};
    }

    if (isNeutral) {
        const lx = scale(l, 0, 0.5, pole.l, minFgL);
        return {h: pole.h, s: clampPoleSaturation(pole, lx), l: lx, a};
    }

    let hx = h;
    let lx: number;
    if (isBlue) {
        hx = modifyBlueFgHue(h);
        lx = scale(l, 0, 0.5, pole.l, Math.min(1, minFgL + 0.05));
    } else {
        lx = scale(l, 0, 0.5, pole.l, minFgL);
    }

    return {h: hx, s, l: lx, a};
}

function _modifyForegroundColor(rgb: RGBA, theme: Theme) {
    if (theme.mode === 0) {
        if (__PLUS__) {
            const poles = getTextPoles(theme);
            return modifyColorWithCache(rgb, theme, modifyLightSchemeColorExtended, poles[0], poles[1]);
        }
        return modifyLightSchemeColor(rgb, theme);
    }
    if (__PLUS__) {
        const poles = getTextPoles(theme);
        return modifyColorWithCache(rgb, theme, modifyFgColorExtended, poles[0], poles[1]);
    }
    const poleFg = getFgPole(theme);
    const poleBg = getBgPole(theme);
    return modifyColorWithCache(rgb, theme, modifyFgHSL, poleFg, poleBg);
}

export function modifyForegroundColor(rgb: RGBA, theme: Theme, shouldRegisterColorVariable = true): string {
    if (!shouldRegisterColorVariable) {
        return _modifyForegroundColor(rgb, theme);
    }
    return modifyAndRegisterColor('text', rgb, theme, _modifyForegroundColor);
}

function modifyBorderHSL({h, s, l, a = 1}: HSLA, poleFg: HSLA, poleBg: HSLA): HSLA {
    const chroma = getChroma(s, l);
    const isNeutral = l < 0.2 || s < 0.24 || chroma < NEUTRAL_CHROMA_THRESHOLD || (l < 0.5 && isTintedLikePage(h, chroma));
    const minBorderL = Math.min(0.4, poleBg.l + 0.07);
    const maxBorderL = Math.min(0.6, Math.max(0.45, poleBg.l + 0.32));

    if (isNeutral && l > 0.7 && a > 0 && a < 0.5) {
        const lx = scale(l, 0.5, 1, Math.max(0.55, maxBorderL), poleFg.l);
        return {h: poleFg.h, s: clampPoleSaturation(poleFg, lx), l: lx, a};
    }

    let lx: number;
    if (darkPageSurface) {
        lx = l < 0.5 ?
            getDarkSurfaceLightness(l, 1, poleBg) :
            scale(l, 0.5, 1, Math.min(getMaxBgLightness(poleBg), maxBorderL), maxBorderL);
    } else {
        lx = scale(l, 0, 1, maxBorderL, minBorderL);
    }

    if (isNeutral) {
        return {h: poleBg.h, s: clampPoleSaturation(poleBg, lx), l: lx, a};
    }

    return {h, s, l: lx, a};
}

function _modifyBorderColor(rgb: RGBA, theme: Theme) {
    if (theme.mode === 0) {
        return modifyLightSchemeColor(rgb, theme);
    }
    const poleFg = getFgPole(theme);
    const poleBg = getBgPole(theme);
    return modifyColorWithCache(rgb, theme, modifyBorderHSL, poleFg, poleBg);
}

export function modifyBorderColor(rgb: RGBA, theme: Theme, shouldRegisterColorVariable = true): string {
    if (!shouldRegisterColorVariable) {
        return _modifyBorderColor(rgb, theme);
    }
    return modifyAndRegisterColor('border', rgb, theme, _modifyBorderColor);
}

function _modifyShadowColor(rgb: RGBA, theme: Theme) {
    if (theme.mode === 0) {
        return modifyLightSchemeColor(rgb, theme);
    }
    const poleBg = getBgPole(theme);
    const poleFg = getFgPole(theme);
    return modifyColorWithCache(rgb, theme, modifyShadowHSL, poleBg, poleFg);
}

export function modifyShadowColor(rgb: RGBA, theme: Theme, shouldRegisterColorVariable = true): string {
    if (!shouldRegisterColorVariable) {
        return _modifyShadowColor(rgb, theme);
    }
    return modifyAndRegisterColor('shadow', rgb, theme, _modifyShadowColor);
}

function _modifyGradientColor(rgb: RGBA, theme: Theme) {
    if (theme.mode === 0) {
        return modifyLightSchemeColor(rgb, theme);
    }
    const poleBg = getBgPole(theme);
    return modifyColorWithCache(rgb, theme, modifyGradientHSL, poleBg);
}

export function modifyGradientColor(rgb: RGBA, theme: Theme, shouldRegisterColorVariable = true): string {
    if (!shouldRegisterColorVariable) {
        return _modifyGradientColor(rgb, theme);
    }
    return modifyAndRegisterColor('gradient', rgb, theme, _modifyGradientColor);
}
