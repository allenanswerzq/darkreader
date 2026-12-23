import type {RGBA} from '../../utils/color';
import {parseColorWithCache} from '../../utils/color';
import {getDuration} from '../../utils/time';
import {addReadyStateCompleteListener} from '../utils/dom';

import {findDarkPageSurface, findPageSurface, isSameColor} from './page-surface';

const COLUMNS_COUNT = 5;
const ROWS_COUNT = 4;

function samplePage(): Element[] {
    const elements: Element[] = [];
    for (let row = 0; row < ROWS_COUNT; row++) {
        for (let column = 0; column < COLUMNS_COUNT; column++) {
            const x = (column + 0.5) * innerWidth / COLUMNS_COUNT;
            const y = (row + 0.5) * innerHeight / ROWS_COUNT;
            elements.push(document.elementFromPoint(x, y) ?? document.body);
        }
    }
    return elements;
}

const DARK_CANVAS_COLOR: RGBA = {r: 18, g: 18, b: 18, a: 1};
const LIGHT_CANVAS_COLOR: RGBA = {r: 255, g: 255, b: 255, a: 1};

function getCanvasColor(): RGBA | null {
    if (window !== window.top) {
        // Frames are transparent by default
        return null;
    }
    const isDarkScheme = getComputedStyle(document.documentElement).colorScheme === 'dark';
    return isDarkScheme ? DARK_CANVAS_COLOR : LIGHT_CANVAS_COLOR;
}

function readBackgroundColor(element: Element): RGBA | null {
    const color = parseColorWithCache(getComputedStyle(element).backgroundColor);
    return color && color.a !== 0 ? color : null;
}

function readBackgroundLayers(elements: Element[]): RGBA[][] {
    const canvas = getCanvasColor();
    const cache = new Map<Element, RGBA[]>();

    function getLayers(element: Element | null): RGBA[] {
        if (!element) {
            return canvas ? [canvas] : [];
        }
        let layers = cache.get(element);
        if (!layers) {
            let color = readBackgroundColor(element);
            if (!color && element === document.documentElement) {
                // The browser paints the whole page with the color of the body
                color = readBackgroundColor(document.body);
            }
            layers = getLayers(element.parentElement);
            if (color) {
                layers = layers.concat(color);
            }
            cache.set(element, layers);
        }
        return layers;
    }

    return elements.map(getLayers);
}

let transitionsBlocker: HTMLStyleElement | null = null;

function getDarkReaderSheets(): CSSStyleSheet[] {
    // These styles are hidden from document.styleSheets when the proxy is in the same context
    const styles = Array.from(document.querySelectorAll<HTMLStyleElement>('style.darkreader'));
    return styles
        .map((style) => style.sheet)
        .concat(Array.from(document.adoptedStyleSheets ?? []).filter(
            (sheet) => (sheet.cssRules[0] as CSSStyleRule)?.selectorText?.startsWith('#__darkreader')
        ))
        .filter((sheet) => sheet && !sheet.disabled) as CSSStyleSheet[];
}

function isDarkReaderActive() {
    return getComputedStyle(document.documentElement).getPropertyValue('--darkreader-neutral-background') !== '';
}

function withoutDarkReader<T>(callback: () => T): T | null {
    if (!transitionsBlocker?.isConnected) {
        transitionsBlocker = document.createElement('style');
        transitionsBlocker.classList.add('darkreader');
        transitionsBlocker.classList.add('darkreader--transitions-blocker');
        transitionsBlocker.textContent = '*, ::before, ::after { transition: none !important; }';
        (document.head ?? document.documentElement).append(transitionsBlocker);
    }
    const blockerSheet = transitionsBlocker.sheet;
    const sheets = getDarkReaderSheets().filter((sheet) => sheet !== blockerSheet);
    blockerSheet && (blockerSheet.disabled = false);
    sheets.forEach((sheet) => sheet.disabled = true);
    try {
        // Some sites don't let the styles be disabled. The modified colors
        // should not be taken for the original ones then.
        return isDarkReaderActive() ? null : callback();
    } finally {
        sheets.forEach((sheet) => sheet.disabled = false);
        // Colors should be back before transitions are
        document.body.getBoundingClientRect();
        blockerSheet && (blockerSheet.disabled = true);
    }
}

const QUIET_PERIOD = getDuration({seconds: 0.3});
const MAX_CHECK_DELAY = getDuration({seconds: 2});
const LATE_CONTENT_DELAYS = [getDuration({seconds: 1}), getDuration({seconds: 4})];

interface PageSurfaceOptions {
    initialSurface: RGBA | null;
    canCheck: () => boolean;
    onSurfaceFound: (surface: RGBA | null) => void;
}

let options: PageSurfaceOptions | null = null;
let surface: RGBA | null = null;
let modifiedSurface: RGBA | null = null;
let checkTimeoutId: ReturnType<typeof setTimeout> | null = null;
let firstRequestTime = 0;
let lateContentTimeoutIds: Array<ReturnType<typeof setTimeout>> = [];
let rootObserver: MutationObserver | null = null;

// Sites switch between light and dark modes with the attributes of the root elements,
// but also use them for opened menus, scroll position etc. These don't have to be checked twice.
const checkedRootStates = new Map<string, RGBA | null>();

function isRootAttribute(name: string) {
    return !name.startsWith('data-darkreader-');
}

function getRootState(): string {
    return [document.documentElement, document.body]
        .flatMap((element) => Array.from(element.attributes))
        .filter(({name}) => isRootAttribute(name) && name !== 'style')
        .map(({name, value}) => `${name}=${value}`)
        .join(';');
}

function check() {
    checkTimeoutId = null;
    if (!options || !document.body || innerWidth === 0 || innerHeight === 0 || !options.canCheck()) {
        return;
    }
    rootObserver?.observe(document.body, {attributes: true});

    // Reading the original colors restyles the whole page,
    // so do it only when the page could have become different.
    const elements = samplePage();
    const modified = findPageSurface(readBackgroundLayers(elements), modifiedSurface);
    const rootState = getRootState();
    const isRootChecked = checkedRootStates.has(rootState) && isSameColor(checkedRootStates.get(rootState)!, surface);
    if (isRootChecked && isSameColor(modified, modifiedSurface)) {
        return;
    }

    const layers = withoutDarkReader(() => readBackgroundLayers(elements));
    surface = layers && findDarkPageSurface(layers, surface);
    checkedRootStates.set(rootState, surface);
    options.onSurfaceFound(surface);
    modifiedSurface = findPageSurface(readBackgroundLayers(elements), null);
}

export function requestPageSurfaceCheck(): void {
    if (!options) {
        return;
    }
    const now = performance.now();
    if (checkTimeoutId == null) {
        firstRequestTime = now;
    } else if (now - firstRequestTime < MAX_CHECK_DELAY) {
        clearTimeout(checkTimeoutId);
    } else {
        return;
    }
    checkTimeoutId = setTimeout(check, modifiedSurface ? QUIET_PERIOD : 0);
}

function onPageLoad() {
    requestPageSurfaceCheck();
    lateContentTimeoutIds = LATE_CONTENT_DELAYS.map((delay) => setTimeout(requestPageSurfaceCheck, delay));
}

export function watchPageSurface(watchOptions: PageSurfaceOptions): void {
    stopWatchingPageSurface();
    options = watchOptions;
    surface = options.initialSurface;

    rootObserver = new MutationObserver((mutations) => {
        if (mutations.some(({attributeName}) => isRootAttribute(attributeName!))) {
            requestPageSurfaceCheck();
        }
    });
    rootObserver.observe(document.documentElement, {attributes: true});

    requestPageSurfaceCheck();
    addReadyStateCompleteListener(onPageLoad);
}

export function stopWatchingPageSurface(): void {
    options = null;
    surface = null;
    modifiedSurface = null;
    checkedRootStates.clear();
    rootObserver?.disconnect();
    rootObserver = null;
    if (checkTimeoutId != null) {
        clearTimeout(checkTimeoutId);
        checkTimeoutId = null;
    }
    lateContentTimeoutIds.forEach((id) => clearTimeout(id));
    lateContentTimeoutIds = [];
}
