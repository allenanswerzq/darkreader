import {DEFAULT_COLORS} from '../../defaults';
import type {Theme} from '../../definitions';
import {parse, rgbToHSL} from '../../utils/color';
import {clamp} from '../../utils/math';

export type ImgKind = 'none' | 'white-photo' | 'document';

export const IMG_ATTR = 'data-darkreader-img';
export const IMG_OVERRIDE_ATTR = 'data-darkreader-img-override';
export const IMG_FILTER_SVG_ID = 'darkreader-image-filters';
export const MIN_MAJOR_DIM = 48;
export const MIN_MINOR_DIM = 16;

const DEFAULT_DOCUMENT_CHROMA_SCALE = 0.9;

function parseThemePoleRGB(hex: string | undefined, fallbackHex: string): [number, number, number] {
    const parsed = parse(hex || fallbackHex) ?? parse(fallbackHex)!;
    return [parsed.r / 255, parsed.g / 255, parsed.b / 255];
}

/**
 * Generates per-channel sRGB lookup table values for <feComponentTransfer>
 * that preserve darks/midtones (slope 1 at black) and smoothly roll off bright
 * highlights to a theme-harmonized paper ceiling: f(x) = x - (1 - ceil) * x^3.
 */
export function buildWhitePhotoTableValues(
    theme: Theme,
    steps = 16,
): {r: string; g: string; b: string; ceilings: [number, number, number]} {
    const bgHex = theme.darkSchemeBackgroundColor || DEFAULT_COLORS.darkScheme.background;
    const fgHex = theme.darkSchemeTextColor || DEFAULT_COLORS.darkScheme.text;
    const bgParsed = parse(bgHex) ?? parse(DEFAULT_COLORS.darkScheme.background)!;
    const bgHSL = rgbToHSL(bgParsed);
    const [fgR, fgG, fgB] = parseThemePoleRGB(fgHex, DEFAULT_COLORS.darkScheme.text);

    const baseCeiling = clamp(0.68 + bgHSL.l * 0.35, 0.70, 0.78);
    const fgMean = (fgR + fgG + fgB) / 3;
    const tintR = clamp((fgR - fgMean) * 0.25, -0.035, 0.035);
    const tintG = clamp((fgG - fgMean) * 0.25, -0.035, 0.035);
    const tintB = clamp((fgB - fgMean) * 0.25, -0.035, 0.035);

    const ceilR = clamp(baseCeiling + tintR, 0.68, 0.82);
    const ceilG = clamp(baseCeiling + tintG, 0.68, 0.82);
    const ceilB = clamp(baseCeiling + tintB, 0.68, 0.82);

    const buildChannel = (ceil: number): string => {
        const k = 1 - ceil;
        const values: string[] = [];
        for (let i = 0; i <= steps; i++) {
            const x = i / steps;
            const y = clamp(x - k * x * x * x, 0, 1);
            values.push(y.toFixed(4));
        }
        return values.join(' ');
    };

    return {
        r: buildChannel(ceilR),
        g: buildChannel(ceilG),
        b: buildChannel(ceilB),
        ceilings: [ceilR, ceilG, ceilB],
    };
}

/**
 * Generates a single 5x4 SVG <feColorMatrix> values string that remaps
 * white (#fff) -> darkSchemeBackgroundColor and black (#000) -> darkSchemeTextColor
 * along the neutral axis while preserving hue of colored chart lines/accents
 * independently of the theme foreground's own tint.
 */
export function buildDocumentMatrixValues(theme: Theme, chromaScale = DEFAULT_DOCUMENT_CHROMA_SCALE): string {
    const [bgR, bgG, bgB] = parseThemePoleRGB(theme.darkSchemeBackgroundColor, DEFAULT_COLORS.darkScheme.background);
    const [fgR, fgG, fgB] = parseThemePoleRGB(theme.darkSchemeTextColor, DEFAULT_COLORS.darkScheme.text);

    const dR = fgR - bgR;
    const dG = fgG - bgG;
    const dB = fgB - bgB;
    const s = chromaScale;

    const kR = -(dR + s) / 3;
    const kG = -(dG + s) / 3;
    const kB = -(dB + s) / 3;

    const rows = [
        [kR + s, kR, kR, 0, fgR],
        [kG, kG + s, kG, 0, fgG],
        [kB, kB, kB + s, 0, fgB],
        [0, 0, 0, 1, 0],
    ];
    return rows.map((row) => row.map((v) => v.toFixed(4)).join(' ')).join(' ');
}

/**
 * Pure pixel classifier for downsampled (<= 32x32) RGBA image buffers.
 * Separates normal/dark photos ('none'), white-backdrop photos/artwork ('white-photo'),
 * and white-background diagrams/charts/documents/light UI screenshots ('document').
 */
export function classifyImagePixels(
    data: Uint8ClampedArray,
    width: number,
    height: number,
    naturalWidth: number,
    naturalHeight: number,
): ImgKind {
    if (width <= 0 || height <= 0 || data.length < width * height * 4) {
        return 'none';
    }
    const majorDim = Math.max(naturalWidth, naturalHeight);
    const minorDim = Math.min(naturalWidth, naturalHeight);
    if (majorDim < MIN_MAJOR_DIM || minorDim < MIN_MINOR_DIM) {
        return 'none';
    }

    const totalPixels = width * height;
    const isNearWhite = new Uint8Array(totalPixels);
    const isOpaque = new Uint8Array(totalPixels);

    let transparentCount = 0;
    let opaqueCount = 0;
    let nearWhiteCount = 0;
    let lightNeutralCount = 0;
    let borderOpaqueCount = 0;
    let borderNearWhiteCount = 0;
    let nonWhiteCount = 0;

    const chromaticBins = new Set<number>();
    const allNonWhiteBins = new Set<number>();

    for (let y = 0; y < height; y++) {
        const onBorderY = y === 0 || y === height - 1;
        for (let x = 0; x < width; x++) {
            const idx = y * width + x;
            const p = idx * 4;
            const r = data[p];
            const g = data[p + 1];
            const b = data[p + 2];
            const a = data[p + 3];

            if (a < 217) {
                transparentCount++;
                continue;
            }

            isOpaque[idx] = 1;
            opaqueCount++;
            const onBorder = onBorderY || x === 0 || x === width - 1;
            if (onBorder) {
                borderOpaqueCount++;
            }

            const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
            const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
            const chroma = (maxC - minC) / 255;
            const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

            if (lum >= 0.88 && chroma <= 0.08) {
                isNearWhite[idx] = 1;
                nearWhiteCount++;
                lightNeutralCount++;
                if (onBorder) {
                    borderNearWhiteCount++;
                }
            } else {
                if (lum >= 0.78 && chroma <= 0.08) {
                    lightNeutralCount++;
                }
                nonWhiteCount++;
                const bin = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
                allNonWhiteBins.add(bin);
                if (chroma > 0.12) {
                    chromaticBins.add(bin);
                }
            }
        }
    }

    if (opaqueCount === 0) {
        return 'none';
    }
    if (transparentCount / totalPixels >= 0.15) {
        return 'none';
    }

    const nearWhiteRatio = nearWhiteCount / opaqueCount;
    const lightNeutralRatio = lightNeutralCount / opaqueCount;
    const borderNearWhiteRatio = borderOpaqueCount > 0 ? borderNearWhiteCount / borderOpaqueCount : 0;

    const hasWhiteBackground = (
        (borderNearWhiteRatio >= 0.60 && nearWhiteRatio >= 0.25) ||
        nearWhiteRatio >= 0.70
    );
    if (!hasWhiteBackground) {
        return 'none';
    }

    if (nonWhiteCount / opaqueCount < 0.01) {
        return 'document';
    }

    // Detect continuous photographic shading inside solid non-white regions.
    // Flat chart bars/UI boxes have delta ~ 0 (or tiny JPEG noise < 10),
    // and sharp ink strokes touch near-white pixels or jump by > 90.
    let shadedInteriorCount = 0;
    for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
            const idx = y * width + x;
            if (!isOpaque[idx] || isNearWhite[idx]) {
                continue;
            }
            const up = idx - width;
            const down = idx + width;
            const left = idx - 1;
            const right = idx + 1;
            if (
                !isOpaque[up] || isNearWhite[up] ||
                !isOpaque[down] || isNearWhite[down] ||
                !isOpaque[left] || isNearWhite[left] ||
                !isOpaque[right] || isNearWhite[right]
            ) {
                continue;
            }
            const p = idx * 4;
            const r = data[p];
            const g = data[p + 1];
            const b = data[p + 2];

            let maxDelta = 0;
            const neighbors = [up, down, left, right];
            for (let n = 0; n < 4; n++) {
                const np = neighbors[n] * 4;
                const dr = Math.abs(r - data[np]);
                const dg = Math.abs(g - data[np + 1]);
                const db = Math.abs(b - data[np + 2]);
                const d = dr > dg ? (dr > db ? dr : db) : (dg > db ? dg : db);
                if (d > maxDelta) {
                    maxDelta = d;
                }
            }
            if (maxDelta >= 10 && maxDelta <= 90) {
                shadedInteriorCount++;
            }
        }
    }

    const shadedInteriorRatio = shadedInteriorCount / nonWhiteCount;
    const shadedOpaqueRatio = shadedInteriorCount / opaqueCount;

    const isDocument = (
        (nearWhiteRatio >= 0.45 || lightNeutralRatio >= 0.55) &&
        chromaticBins.size <= 18 &&
        allNonWhiteBins.size <= 28 &&
        shadedInteriorRatio < 0.18 &&
        shadedOpaqueRatio < 0.07
    );

    return isDocument ? 'document' : 'white-photo';
}

/**
 * Whether sampled pixels are of something painted over a light background,
 * such as a chart. Mostly transparent ones show what is behind them instead.
 */
export function isLightBackdrop(data: Uint8ClampedArray): boolean {
    const totalCount = data.length / 4;
    let opaqueCount = 0;
    let lightCount = 0;
    for (let p = 0; p < data.length; p += 4) {
        if (data[p + 3] < 217) {
            continue;
        }
        opaqueCount++;
        const lum = (0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2]) / 255;
        if (lum >= 0.75) {
            lightCount++;
        }
    }
    return opaqueCount > totalCount * 0.85 && lightCount > opaqueCount / 2;
}

export function getImageFilterIds(revision: number): {photoId: string; docId: string} {
    return {
        photoId: `darkreader-img-photo-${revision}`,
        docId: `darkreader-img-doc-${revision}`,
    };
}

export function getImageSoftenCSS(theme: Theme, revision: number): string {
    if (theme.mode !== 1) {
        return '';
    }
    const {photoId, docId} = getImageFilterIds(revision);
    return [
        `[${IMG_ATTR}="white-photo"] {`,
        `    filter: url("#${photoId}") !important;`,
        '}',
        `[${IMG_ATTR}="document"] {`,
        `    filter: url("#${docId}") !important;`,
        '}',
    ].join('\n');
}

export function getShadowImageSoftenCSS(theme: Theme): string {
    if (theme.mode !== 1) {
        return '';
    }
    return [
        `[${IMG_ATTR}="white-photo"] {`,
        '    filter: brightness(0.76) contrast(1.03) !important;',
        '}',
        `[${IMG_ATTR}="document"] {`,
        '    filter: invert(100%) hue-rotate(180deg) brightness(0.90) !important;',
        '}',
    ].join('\n');
}
