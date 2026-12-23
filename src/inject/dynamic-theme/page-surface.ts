import type {RGBA} from '../../utils/color';
import {getSRGBLightness} from '../../utils/color';

const MAX_DARK_LIGHTNESS = 0.35;
const MIN_DARK_SHARE = 0.6;
const MIN_PAGE_SHARE = 0.2;
const MIN_PREV_PAGE_SHARE = 0.1;

function isDark({r, g, b}: RGBA) {
    return getSRGBLightness(r, g, b) < MAX_DARK_LIGHTNESS;
}

export function isSameColor(a: RGBA | null, b: RGBA | null) {
    return a === b || Boolean(a && b && a.r === b.r && a.g === b.g && a.b === b.b);
}

function getOpaquePoints(points: RGBA[][]): RGBA[][] {
    return points
        .map((layers) => layers.filter(({a = 1}) => a > 0.95))
        .filter((layers) => layers.length > 0);
}

/**
 * Finds the color that is seen as the page background: it is below
 * the others, but is not covered by them almost everywhere.
 * @param points Background layers at several points of the page, starting from the root element.
 * @param prev The color to prefer while it is still visible, so that the result doesn't flicker.
 */
export function findPageSurface(points: RGBA[][], prev: RGBA | null): RGBA | null {
    interface Surface {
        color: RGBA;
        depth: number;
        share: number;
    }

    const opaquePoints = getOpaquePoints(points);
    const surfaces: Surface[] = [];
    opaquePoints.forEach((layers) => {
        const depth = layers.length - 1;
        const color = layers[depth];
        let surface = surfaces.find((s) => isSameColor(s.color, color));
        if (!surface) {
            surface = {color, depth, share: 0};
            surfaces.push(surface);
        }
        surface.depth = Math.min(surface.depth, depth);
        surface.share += 1 / opaquePoints.length;
    });
    if (surfaces.length === 0) {
        return null;
    }

    const prevSurface = prev && surfaces.find((s) => isSameColor(s.color, prev));
    if (prevSurface && prevSurface.share >= MIN_PREV_PAGE_SHARE) {
        return prevSurface.color;
    }

    surfaces.sort((a, b) => b.share - a.share);
    return surfaces
        .filter((s) => s.share >= MIN_PAGE_SHARE)
        .reduce((a, b) => b.depth < a.depth ? b : a, surfaces[0])
        .color;
}

/**
 * Finds the page background of a site that is dark already.
 */
export function findDarkPageSurface(points: RGBA[][], prev: RGBA | null): RGBA | null {
    const darkPoints = getOpaquePoints(points).filter((layers) => isDark(layers[layers.length - 1]));
    if (darkPoints.length < points.length * MIN_DARK_SHARE) {
        return null;
    }
    return findPageSurface(darkPoints, prev);
}
