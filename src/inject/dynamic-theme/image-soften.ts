import type {Theme} from '../../definitions';
import {getAbsoluteURL} from '../../utils/url';
import {removeNode} from '../utils/dom';
import {logWarn} from '../utils/log';

import {registerChartCanvas, startChartSoftening, stopChartSoftening} from './chart-soften';
import {getCSSURLValue} from './css-rules';
import {
    buildDocumentMatrixValues,
    buildWhitePhotoTableValues,
    classifyImagePixels,
    getImageFilterIds,
    getImageSoftenCSS,
    getShadowImageSoftenCSS,
    IMG_ATTR,
    IMG_FILTER_SVG_ID,
    IMG_OVERRIDE_ATTR,
    MIN_MAJOR_DIM,
    MIN_MINOR_DIM,
} from './image-soften-core';
import type {ImgKind} from './image-soften-core';
import {bgFetch} from './network';

export {getShadowImageSoftenCSS};

const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_ANALYSIS_PIXELS = 32 * 32;
const MAX_CACHE_ENTRIES = 500;
const MAX_CONCURRENT_FETCHES = 4;
const SCROLL_SETTLE_MS = 100;
const MAX_SCROLL_DEFER_MS = 500;
const FLUSH_TIME_BUDGET_MS = 3;
const MAX_SHOWN_IMAGE_SIBLINGS = 4;
const MIN_SHOWN_DOCUMENT_DIM = 100;

let activeTheme: Theme | null = null;
let lastFilterSignature = '';
let filterRevision = 0;

let ignoredSelectors: string[] = [];
let invertedSelectors: string[] = [];

const classificationCache = new Map<string, ImgKind>();
const inFlightClassifications = new Map<string, Promise<ImgKind>>();
let analyzedSrcByImg = new WeakMap<HTMLImageElement, string>();
const corsDeniedOrigins = new Set<string>();
let observedImages = new WeakSet<HTMLImageElement>();
const visiblePendingImages = new WeakSet<HTMLImageElement>();
const watchedRoots = new Set<Document | ShadowRoot>();
const rootObservers = new Map<Document | ShadowRoot, MutationObserver>();

let intersectionObserver: IntersectionObserver | null = null;
let isWatching = false;
let analysisCanvas: HTMLCanvasElement | null = null;
let analysisCtx: CanvasRenderingContext2D | null = null;
const pendingAnalyzeQueue = new Set<HTMLImageElement>();
let flushTimer: number | null = null;
let flushIdleId: number | null = null;
let lastScrollTime = 0;
let firstDeferredTime = 0;
let isScrollListening = false;

let activeFetchCount = 0;
const fetchQueue: Array<() => void> = [];

function enqueueFetch<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const run = () => {
            activeFetchCount++;
            task()
                .then(resolve, reject)
                .finally(() => {
                    activeFetchCount--;
                    const next = fetchQueue.shift();
                    if (next) {
                        next();
                    }
                });
        };
        if (activeFetchCount < MAX_CONCURRENT_FETCHES) {
            run();
        } else {
            fetchQueue.push(run);
        }
    });
}

function getAnalysisContext(): CanvasRenderingContext2D {
    if (!analysisCanvas || !analysisCtx) {
        analysisCanvas = document.createElement('canvas');
        analysisCanvas.width = 64;
        analysisCanvas.height = 64;
        analysisCtx = analysisCanvas.getContext('2d', {willReadFrequently: true})!;
        analysisCtx.imageSmoothingEnabled = false;
    }
    return analysisCtx;
}

function resetAnalysisCanvas(): void {
    analysisCanvas = null;
    analysisCtx = null;
}

function getSampleDimensions(sw: number, sh: number): [number, number] {
    const k = Math.min(1, Math.sqrt(MAX_ANALYSIS_PIXELS / (sw * sh)));
    const w = Math.max(1, Math.min(64, Math.ceil(sw * k)));
    const h = Math.max(1, Math.min(64, Math.ceil(sh * k)));
    return [w, h];
}

function classifyDrawable(
    drawable: HTMLImageElement | ImageBitmap,
    naturalWidth: number,
    naturalHeight: number,
): ImgKind {
    const majorDim = Math.max(naturalWidth, naturalHeight);
    const minorDim = Math.min(naturalWidth, naturalHeight);
    if (majorDim < MIN_MAJOR_DIM || minorDim < MIN_MINOR_DIM) {
        return 'none';
    }
    const ctx = getAnalysisContext();
    const [w, h] = getSampleDimensions(naturalWidth, naturalHeight);
    if (analysisCanvas!.width < w) {
        analysisCanvas!.width = w;
    }
    if (analysisCanvas!.height < h) {
        analysisCanvas!.height = h;
    }
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, w, h);
    try {
        ctx.drawImage(drawable, 0, 0, naturalWidth, naturalHeight, 0, 0, w, h);
        const imageData = ctx.getImageData(0, 0, w, h);
        return classifyImagePixels(imageData.data, w, h, naturalWidth, naturalHeight);
    } catch (err) {
        // Drawing a cross-origin image permanently taints the canvas in Chromium.
        // Discard it immediately so subsequent clean ImageBitmaps/data URLs can be read.
        resetAnalysisCanvas();
        throw err;
    }
}

function isLikelyOriginClean(img: HTMLImageElement, src: string): boolean {
    if (src.startsWith('data:') || src.startsWith('blob:')) {
        return true;
    }
    if (img.crossOrigin === 'anonymous' || img.crossOrigin === 'use-credentials') {
        return true;
    }
    try {
        return new URL(src, location.href).origin === location.origin;
    } catch {
        return false;
    }
}

function dataURLToBlobSync(dataURL: string): Blob | null {
    const colonIndex = dataURL.indexOf(':');
    const semicolonIndex = dataURL.indexOf(';', colonIndex + 1);
    const commaIndex = dataURL.indexOf(',', semicolonIndex + 1);
    if (colonIndex < 0 || semicolonIndex < 0 || commaIndex < 0) {
        return null;
    }
    const mediaType = dataURL.substring(colonIndex + 1, semicolonIndex);
    const encoding = dataURL.substring(semicolonIndex + 1, commaIndex).toLowerCase();
    if (encoding !== 'base64' || !mediaType) {
        return null;
    }
    let base64Content = dataURL.substring(commaIndex + 1);
    if (base64Content.includes('%')) {
        base64Content = decodeURIComponent(base64Content);
    }
    const binary = atob(base64Content);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], {type: mediaType});
}

function loadBitmapOrImage(blob: Blob): Promise<ImageBitmap | HTMLImageElement> {
    if (blob.type !== 'image/svg+xml' && typeof createImageBitmap === 'function') {
        return createImageBitmap(blob).catch(() => loadImageFromBlob(blob));
    }
    return loadImageFromBlob(blob);
}

function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
    return new Promise<HTMLImageElement>((resolve, reject) => {
        const objectURL = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => {
            URL.revokeObjectURL(objectURL);
            resolve(img);
        };
        img.onerror = () => {
            URL.revokeObjectURL(objectURL);
            reject(new Error('Failed to decode image blob'));
        };
        img.src = objectURL;
    });
}

function loadImageFromDataURL(dataURL: string): Promise<HTMLImageElement> {
    return new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Failed to decode image data URL'));
        img.src = dataURL;
    });
}

async function decodeAndClassifyBlob(blob: Blob): Promise<ImgKind> {
    const drawable = await loadBitmapOrImage(blob);
    try {
        const nw = drawable instanceof HTMLImageElement ? drawable.naturalWidth : drawable.width;
        const nh = drawable instanceof HTMLImageElement ? drawable.naturalHeight : drawable.height;
        return classifyDrawable(drawable, nw, nh);
    } finally {
        if (!(drawable instanceof HTMLImageElement)) {
            drawable.close();
        }
    }
}

async function fetchAndClassifyRemote(url: string): Promise<ImgKind> {
    if (!url || url.startsWith('data:') || url.startsWith('blob:')) {
        return 'none';
    }

    let origin = '';
    try {
        origin = new URL(url, location.href).origin;
    } catch {
        return 'none';
    }

    // Try a direct CORS cached fetch first (zero service worker IPC, works for
    // Wikimedia, GitHub, Cloudflare, S3/R2, etc. and follows redirects cleanly).
    if (!corsDeniedOrigins.has(origin)) {
        try {
            const response = await fetch(url, {
                mode: 'cors',
                cache: 'force-cache',
                credentials: 'omit',
            });
            if (response.ok) {
                const blob = await response.blob();
                return await decodeAndClassifyBlob(blob);
            }
        } catch {
            // Cross-origin without ACAO header; remember origin and fall back to background fetch.
            if (corsDeniedOrigins.size < 200) {
                corsDeniedOrigins.add(origin);
            }
        }
    }

    try {
        const dataURL = await bgFetch({
            url,
            responseType: 'data-url',
            origin: location.origin,
        });
        if (!dataURL || !dataURL.startsWith('data:image/')) {
            return 'none';
        }
        const blob = dataURLToBlobSync(dataURL);
        if (blob) {
            return await decodeAndClassifyBlob(blob);
        }
        const decoded = await loadImageFromDataURL(dataURL);
        return classifyDrawable(decoded, decoded.naturalWidth, decoded.naturalHeight);
    } catch (err) {
        logWarn(`Image soften fetch skipped for ${url}:`, err);
        return 'none';
    }
}

function cacheSet(src: string, kind: ImgKind): void {
    if (classificationCache.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = classificationCache.keys().next().value;
        if (oldestKey !== undefined) {
            classificationCache.delete(oldestKey);
        }
    }
    classificationCache.set(src, kind);
}

function matchesAnySelector(el: Element, selectors: string[], includeAncestors: boolean): boolean {
    for (let i = 0; i < selectors.length; i++) {
        try {
            if (includeAncestors ? Boolean(el.closest(selectors[i])) : el.matches(selectors[i])) {
                return true;
            }
        } catch {
            // Ignore non-standard or invalid selectors from site fixes
        }
    }
    return false;
}

function hasInlineSiteFilter(img: HTMLImageElement): boolean {
    if (img.hasAttribute(IMG_ATTR)) {
        return false;
    }
    return Boolean(img.style.filter && img.style.filter !== 'none');
}

function hasSiteAppliedFilter(img: HTMLImageElement): boolean {
    if (img.hasAttribute(IMG_ATTR)) {
        return false;
    }
    if (img.style.filter && img.style.filter !== 'none') {
        return true;
    }
    try {
        const computed = getComputedStyle(img).filter;
        return Boolean(computed && computed !== 'none');
    } catch {
        return false;
    }
}

function setKind(element: HTMLElement, kind: ImgKind): void {
    if (kind === 'none') {
        if (element.hasAttribute(IMG_ATTR)) {
            element.removeAttribute(IMG_ATTR);
        }
    } else if (element.getAttribute(IMG_ATTR) !== kind) {
        element.setAttribute(IMG_ATTR, kind);
    }
}

/**
 * React Native Web, as on x.com, shows an image as the background of an empty
 * element, next to an invisible <img> with the same source.
 */
function findBackgroundSibling(img: HTMLImageElement): HTMLElement | null {
    const siblings = img.parentElement?.children;
    if (!siblings || siblings.length > MAX_SHOWN_IMAGE_SIBLINGS) {
        return null;
    }
    for (let i = 0; i < siblings.length; i++) {
        const el = siblings[i];
        if (
            el instanceof HTMLElement && !(el instanceof HTMLImageElement) &&
            el.childElementCount === 0 && el.style.backgroundImage.startsWith('url(')
        ) {
            return el;
        }
    }
    return null;
}

function isShownBySibling(img: HTMLImageElement, sibling: HTMLElement): boolean {
    const {filter, backgroundImage} = sibling.style;
    return (
        (!filter || filter === 'none' || filter === 'brightness(1)') &&
        getAbsoluteURL(location.href, getCSSURLValue(backgroundImage)) === (img.currentSrc || img.src) &&
        getComputedStyle(img).opacity === '0'
    );
}

function applyKindToImg(img: HTMLImageElement, kind: ImgKind): void {
    const sibling = findBackgroundSibling(img);
    if (sibling) {
        const isShown = kind !== 'none' && isShownBySibling(img, sibling);
        setKind(sibling, isShown ? kind : 'none');
        if (isShown) {
            setKind(img, 'none');
            return;
        }
    }
    setKind(img, kind);
}

function getShownKind(img: HTMLImageElement): ImgKind {
    const shown = img.hasAttribute(IMG_ATTR) ? img : findBackgroundSibling(img);
    return (shown?.getAttribute(IMG_ATTR) as ImgKind | null) ?? 'none';
}

function applyClassifiedKind(img: HTMLImageElement, src: string, kind: ImgKind): void {
    analyzedSrcByImg.set(img, src);
    if (kind !== 'none' && hasSiteAppliedFilter(img)) {
        applyKindToImg(img, 'none');
        return;
    }
    // Drawn avatars look like documents, but turn into negatives as ones
    const isSmall = Math.max(img.clientWidth, img.clientHeight) < MIN_SHOWN_DOCUMENT_DIM;
    if (kind === 'document' && isSmall && findBackgroundSibling(img)) {
        kind = 'white-photo';
    }
    applyKindToImg(img, kind);
}

const onScrollActivity = (): void => {
    lastScrollTime = performance.now();
};

function clearScheduledFlush(): void {
    if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    if (flushIdleId !== null && typeof cancelIdleCallback === 'function') {
        cancelIdleCallback(flushIdleId);
        flushIdleId = null;
    }
}

function scheduleFlush(): void {
    if (flushTimer !== null || flushIdleId !== null || pendingAnalyzeQueue.size === 0) {
        return;
    }
    const now = performance.now();
    const sinceScroll = lastScrollTime > 0 ? now - lastScrollTime : SCROLL_SETTLE_MS;
    const deferredFor = firstDeferredTime > 0 ? now - firstDeferredTime : 0;
    if (sinceScroll < SCROLL_SETTLE_MS && deferredFor < MAX_SCROLL_DEFER_MS) {
        const waitMs = Math.min(SCROLL_SETTLE_MS - sinceScroll, MAX_SCROLL_DEFER_MS - deferredFor);
        flushTimer = window.setTimeout(() => {
            flushTimer = null;
            scheduleFlush();
        }, Math.max(16, Math.ceil(waitMs)));
        return;
    }
    if (typeof requestIdleCallback === 'function') {
        flushIdleId = requestIdleCallback(() => {
            flushIdleId = null;
            flushPendingAnalyzeQueue();
        }, {timeout: 50});
    } else {
        flushTimer = window.setTimeout(() => {
            flushTimer = null;
            flushPendingAnalyzeQueue();
        }, 16);
    }
}

function scheduleAnalyzeImg(img: HTMLImageElement): void {
    if (!isWatching || !activeTheme || activeTheme.mode !== 1) {
        return;
    }
    if (pendingAnalyzeQueue.size === 0) {
        firstDeferredTime = performance.now();
    }
    pendingAnalyzeQueue.add(img);
    scheduleFlush();
}

function flushPendingAnalyzeQueue(): void {
    if (!isWatching || !activeTheme || activeTheme.mode !== 1) {
        pendingAnalyzeQueue.clear();
        firstDeferredTime = 0;
        return;
    }
    const start = performance.now();
    const sinceScroll = lastScrollTime > 0 ? start - lastScrollTime : SCROLL_SETTLE_MS;
    const deferredFor = firstDeferredTime > 0 ? start - firstDeferredTime : 0;
    if (sinceScroll < SCROLL_SETTLE_MS && deferredFor < MAX_SCROLL_DEFER_MS) {
        scheduleFlush();
        return;
    }
    const iterator = pendingAnalyzeQueue.values();
    while (pendingAnalyzeQueue.size > 0) {
        const next = iterator.next();
        if (next.done) {
            break;
        }
        const img = next.value;
        pendingAnalyzeQueue.delete(img);
        analyzeImgElement(img);
        if (performance.now() - start >= FLUSH_TIME_BUDGET_MS) {
            break;
        }
    }
    if (pendingAnalyzeQueue.size > 0) {
        firstDeferredTime = performance.now();
        scheduleFlush();
    } else {
        firstDeferredTime = 0;
    }
}

function analyzeImgElement(img: HTMLImageElement): void {
    if (!isWatching || !activeTheme || activeTheme.mode !== 1) {
        return;
    }
    if (!img.isConnected) {
        return;
    }
    if (img.hasAttribute(IMG_OVERRIDE_ATTR)) {
        return;
    }
    if (!img.complete || img.naturalWidth === 0 || img.naturalHeight === 0) {
        visiblePendingImages.add(img);
        return;
    }
    const src = img.currentSrc || img.src;
    if (!src) {
        return;
    }
    if (analyzedSrcByImg.get(img) === src) {
        return;
    }

    const majorDim = Math.max(img.naturalWidth, img.naturalHeight);
    const minorDim = Math.min(img.naturalWidth, img.naturalHeight);
    if (majorDim < MIN_MAJOR_DIM || minorDim < MIN_MINOR_DIM) {
        analyzedSrcByImg.set(img, src);
        applyKindToImg(img, 'none');
        return;
    }

    if (
        matchesAnySelector(img, ignoredSelectors, false) ||
        matchesAnySelector(img, invertedSelectors, true) ||
        hasInlineSiteFilter(img)
    ) {
        analyzedSrcByImg.set(img, src);
        applyKindToImg(img, 'none');
        return;
    }

    const cached = classificationCache.get(src);
    if (cached !== undefined) {
        applyClassifiedKind(img, src, cached);
        return;
    }

    // Fast path: direct drawImage + getImageData for same-origin, data:, blob:, and CORS images.
    if (isLikelyOriginClean(img, src)) {
        try {
            const kind = classifyDrawable(img, img.naturalWidth, img.naturalHeight);
            cacheSet(src, kind);
            applyClassifiedKind(img, src, kind);
            return;
        } catch {
            // Canvas tainted (e.g. same-origin redirect to cross-origin); use async fetch path.
        }
    }

    let pending = inFlightClassifications.get(src);
    if (!pending) {
        pending = enqueueFetch(() => fetchAndClassifyRemote(src))
            .then((kind) => {
                cacheSet(src, kind);
                return kind;
            })
            .catch(() => 'none' as ImgKind)
            .finally(() => {
                inFlightClassifications.delete(src);
            });
        inFlightClassifications.set(src, pending);
    }

    pending.then((kind) => {
        if (!isWatching || !activeTheme || activeTheme.mode !== 1) {
            return;
        }
        if (!img.isConnected || img.hasAttribute(IMG_OVERRIDE_ATTR)) {
            return;
        }
        if ((img.currentSrc || img.src) !== src) {
            return;
        }
        if (kind !== 'none' && lastScrollTime > 0 && performance.now() - lastScrollTime < SCROLL_SETTLE_MS) {
            scheduleAnalyzeImg(img);
            return;
        }
        applyClassifiedKind(img, src, kind);
    });
}

/**
 * The background that shows an invisible image can come after the image was
 * classified and marked itself.
 */
function onBackgroundChange(element: Node): void {
    if (
        !(element instanceof HTMLElement) || element.childElementCount > 0 ||
        element.hasAttribute(IMG_ATTR) || !element.style.backgroundImage.startsWith('url(')
    ) {
        return;
    }
    const img = element.parentElement?.querySelector<HTMLImageElement>(`:scope > img[${IMG_ATTR}]`);
    if (!img || findBackgroundSibling(img) !== element) {
        return;
    }
    const kind = img.getAttribute(IMG_ATTR) as ImgKind;
    if (img.hasAttribute(IMG_OVERRIDE_ATTR)) {
        applyKindToImg(img, kind);
    } else {
        applyClassifiedKind(img, img.currentSrc || img.src, kind);
    }
}

function registerImg(img: HTMLImageElement): void {
    if (!isWatching || !activeTheme || activeTheme.mode !== 1) {
        return;
    }
    if (observedImages.has(img)) {
        return;
    }
    observedImages.add(img);
    if (intersectionObserver) {
        intersectionObserver.observe(img);
    } else {
        scheduleAnalyzeImg(img);
    }
}

function scanNodeForImages(node: Node): void {
    if (node instanceof HTMLImageElement) {
        registerImg(node);
        return;
    }
    if (node instanceof HTMLCanvasElement) {
        registerChartCanvas(node);
        return;
    }
    if (node instanceof Element || node instanceof Document || node instanceof ShadowRoot) {
        const elements = node.querySelectorAll<HTMLImageElement | HTMLCanvasElement>('img, canvas');
        for (let i = 0; i < elements.length; i++) {
            const element = elements[i];
            if (element instanceof HTMLImageElement) {
                registerImg(element);
            } else {
                registerChartCanvas(element);
            }
        }
    }
}

const onCaptureLoad = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof HTMLImageElement)) {
        return;
    }
    if (!isWatching || !activeTheme || activeTheme.mode !== 1) {
        return;
    }
    if (visiblePendingImages.has(target)) {
        visiblePendingImages.delete(target);
        analyzedSrcByImg.delete(target);
        scheduleAnalyzeImg(target);
    } else if (!observedImages.has(target)) {
        registerImg(target);
    }
};

function findClickedImage(target: EventTarget | null): HTMLImageElement | null {
    if (target instanceof HTMLImageElement) {
        return target;
    }
    if (!(target instanceof HTMLElement) || !target.style.backgroundImage) {
        return null;
    }
    const img = target.parentElement?.querySelector<HTMLImageElement>(':scope > img');
    return img && findBackgroundSibling(img) === target ? img : null;
}

const onAltShiftClick = (event: Event): void => {
    const mouse = event as MouseEvent;
    if (!mouse.altKey || !mouse.shiftKey) {
        return;
    }
    if (!isWatching || !activeTheme || activeTheme.mode !== 1) {
        return;
    }
    const target = findClickedImage(mouse.target);
    if (!target) {
        return;
    }
    mouse.preventDefault();
    mouse.stopPropagation();

    const current = getShownKind(target);
    const next: ImgKind = current === 'none' ? 'white-photo' : current === 'white-photo' ? 'document' : 'none';
    target.setAttribute(IMG_OVERRIDE_ATTR, next);
    applyKindToImg(target, next);
};

export function observeImagesInRoot(root: Document | ShadowRoot): void {
    if (watchedRoots.has(root)) {
        if (isWatching && activeTheme?.mode === 1) {
            scanNodeForImages(root);
        }
        return;
    }
    watchedRoots.add(root);
    root.addEventListener('load', onCaptureLoad, true);
    root.addEventListener('click', onAltShiftClick, true);

    const observer = new MutationObserver((mutations) => {
        if (!isWatching || !activeTheme || activeTheme.mode !== 1) {
            return;
        }
        for (let i = 0; i < mutations.length; i++) {
            const mutation = mutations[i];
            if (mutation.type === 'childList') {
                mutation.addedNodes.forEach((added) => scanNodeForImages(added));
            } else if (mutation.attributeName === 'style') {
                onBackgroundChange(mutation.target);
            } else if (mutation.type === 'attributes' && mutation.target instanceof HTMLImageElement) {
                const img = mutation.target;
                const src = img.currentSrc || img.src;
                if (analyzedSrcByImg.get(img) !== src) {
                    analyzedSrcByImg.delete(img);
                    if (!img.hasAttribute(IMG_OVERRIDE_ATTR)) {
                        applyKindToImg(img, 'none');
                    }
                    if (img.complete && img.naturalWidth > 0) {
                        scheduleAnalyzeImg(img);
                    } else {
                        visiblePendingImages.add(img);
                    }
                }
            }
        }
    });

    const targetNode = root instanceof Document ? root.documentElement : root;
    if (targetNode) {
        observer.observe(targetNode, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['src', 'srcset', 'style'],
        });
    }
    rootObservers.set(root, observer);

    if (isWatching && activeTheme?.mode === 1) {
        scanNodeForImages(root);
    }
}

function createOrUpdateFilterSVG(theme: Theme, revision: number): void {
    const target = document.head || document.documentElement;
    if (!target) {
        return;
    }
    const {photoId, docId} = getImageFilterIds(revision);
    const tables = buildWhitePhotoTableValues(theme);
    const docMatrix = buildDocumentMatrixValues(theme);

    let svg = document.getElementById(IMG_FILTER_SVG_ID) as SVGSVGElement | null;
    if (!svg) {
        svg = document.createElementNS(SVG_NS, 'svg');
        svg.id = IMG_FILTER_SVG_ID;
        svg.classList.add('darkreader');
        svg.setAttribute('aria-hidden', 'true');
        svg.style.position = 'fixed';
        svg.style.width = '0';
        svg.style.height = '0';
        svg.style.overflow = 'hidden';
        svg.style.pointerEvents = 'none';
        target.appendChild(svg);
    }

    while (svg.firstChild) {
        svg.removeChild(svg.firstChild);
    }

    const defs = document.createElementNS(SVG_NS, 'defs');

    const photoFilter = document.createElementNS(SVG_NS, 'filter');
    photoFilter.id = photoId;
    photoFilter.setAttribute('color-interpolation-filters', 'sRGB');
    photoFilter.setAttribute('x', '0%');
    photoFilter.setAttribute('y', '0%');
    photoFilter.setAttribute('width', '100%');
    photoFilter.setAttribute('height', '100%');

    const transfer = document.createElementNS(SVG_NS, 'feComponentTransfer');
    const funcR = document.createElementNS(SVG_NS, 'feFuncR');
    funcR.setAttribute('type', 'table');
    funcR.setAttribute('tableValues', tables.r);
    const funcG = document.createElementNS(SVG_NS, 'feFuncG');
    funcG.setAttribute('type', 'table');
    funcG.setAttribute('tableValues', tables.g);
    const funcB = document.createElementNS(SVG_NS, 'feFuncB');
    funcB.setAttribute('type', 'table');
    funcB.setAttribute('tableValues', tables.b);
    transfer.appendChild(funcR);
    transfer.appendChild(funcG);
    transfer.appendChild(funcB);
    photoFilter.appendChild(transfer);

    const docFilter = document.createElementNS(SVG_NS, 'filter');
    docFilter.id = docId;
    docFilter.setAttribute('color-interpolation-filters', 'sRGB');
    docFilter.setAttribute('x', '0%');
    docFilter.setAttribute('y', '0%');
    docFilter.setAttribute('width', '100%');
    docFilter.setAttribute('height', '100%');

    const colorMatrix = document.createElementNS(SVG_NS, 'feColorMatrix');
    colorMatrix.setAttribute('type', 'matrix');
    colorMatrix.setAttribute('values', docMatrix);
    docFilter.appendChild(colorMatrix);

    defs.appendChild(photoFilter);
    defs.appendChild(docFilter);
    svg.appendChild(defs);
}

export function updateImageSoftenSVGAndCSS(theme: Theme): string {
    activeTheme = theme;
    if (theme.mode !== 1) {
        removeNode(document.getElementById(IMG_FILTER_SVG_ID));
        lastFilterSignature = '';
        return '';
    }
    const signature = `${theme.darkSchemeBackgroundColor}|${theme.darkSchemeTextColor}`;
    if (signature !== lastFilterSignature || !document.getElementById(IMG_FILTER_SVG_ID)) {
        filterRevision++;
        lastFilterSignature = signature;
        createOrUpdateFilterSVG(theme, filterRevision);
    }
    return getImageSoftenCSS(theme, filterRevision);
}

export function startImageSoftening(
    theme: Theme,
    ignoreImageSelectors: string[],
    invertSelectors: string[],
): void {
    activeTheme = theme;
    ignoredSelectors = ignoreImageSelectors;
    invertedSelectors = invertSelectors;

    if (theme.mode !== 1) {
        pauseImageSoftening();
        return;
    }

    isWatching = true;
    startChartSoftening((canvas) => (
        matchesAnySelector(canvas, ignoredSelectors, false) ||
        matchesAnySelector(canvas, invertedSelectors, true)
    ));
    if (!isScrollListening && typeof window !== 'undefined') {
        window.addEventListener('scroll', onScrollActivity, {capture: true, passive: true});
        isScrollListening = true;
    }
    if (!intersectionObserver && typeof IntersectionObserver !== 'undefined') {
        intersectionObserver = new IntersectionObserver((entries) => {
            if (!isWatching || !activeTheme || activeTheme.mode !== 1) {
                return;
            }
            for (let i = 0; i < entries.length; i++) {
                const entry = entries[i];
                if (entry.isIntersecting && entry.target instanceof HTMLImageElement) {
                    scheduleAnalyzeImg(entry.target);
                }
            }
        }, {
            rootMargin: '250px 0px',
            threshold: 0,
        });
    }

    observeImagesInRoot(document);
    watchedRoots.forEach((root) => scanNodeForImages(root));
}

function pauseImageSoftening(): void {
    isWatching = false;
    stopChartSoftening();
    intersectionObserver?.disconnect();
    intersectionObserver = null;
    observedImages = new WeakSet<HTMLImageElement>();
    clearScheduledFlush();
    pendingAnalyzeQueue.clear();
    firstDeferredTime = 0;
    lastScrollTime = 0;
    if (isScrollListening && typeof window !== 'undefined') {
        window.removeEventListener('scroll', onScrollActivity, true);
        isScrollListening = false;
    }
}

export function stopImageSoftening(clearAttributes = true): void {
    pauseImageSoftening();
    rootObservers.forEach((observer) => observer.disconnect());
    rootObservers.clear();
    watchedRoots.forEach((root) => {
        root.removeEventListener('load', onCaptureLoad, true);
        root.removeEventListener('click', onAltShiftClick, true);
        if (clearAttributes) {
            root.querySelectorAll(`[${IMG_ATTR}], [${IMG_OVERRIDE_ATTR}]`).forEach((el) => {
                el.removeAttribute(IMG_ATTR);
                el.removeAttribute(IMG_OVERRIDE_ATTR);
            });
        }
    });
    watchedRoots.clear();
    if (clearAttributes) {
        // Forget the images too, or they stay white when the theme comes back
        analyzedSrcByImg = new WeakMap();
    }
    removeNode(document.getElementById(IMG_FILTER_SVG_ID));
    lastFilterSignature = '';
    activeTheme = null;
    ignoredSelectors = [];
    invertedSelectors = [];
    resetAnalysisCanvas();
    inFlightClassifications.clear();
    fetchQueue.splice(0);
}
