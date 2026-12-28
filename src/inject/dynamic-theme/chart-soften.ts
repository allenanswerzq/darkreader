import {IMG_ATTR, isLightBackdrop} from './image-soften-core';

// TradingView's chart library and its Lightweight Charts paint into stacks of
// canvases, where style overrides can't reach. A chart on a light background is
// marked as a document image, which gives it the theme's colors.
// Other canvases stay as they are: QR codes, drawings, and maps need their own.
const CHART_SELECTOR = '.chart-page .chart-container, .tv-lightweight-charts';

const SAMPLE_SIZE = 24;
const NEW_CHART_PERIOD_MS = 5000;
const NEW_CHART_CHECK_MS = 250;
// A site can repaint its chart for another theme without changing the DOM
const CHART_CHECK_MS = 2000;

const charts = new Set<Element>();
let shouldSkipCanvas: (canvas: HTMLCanvasElement) => boolean = () => false;
let sampleCtx: CanvasRenderingContext2D | null = null;
let checkTimer: number | null = null;
let lastCanvasTime = 0;

function samplePixels(canvas: HTMLCanvasElement): Uint8ClampedArray | null {
    if (canvas.width === 0 || canvas.height === 0) {
        return null;
    }
    if (!sampleCtx) {
        const sampleCanvas = document.createElement('canvas');
        sampleCanvas.width = SAMPLE_SIZE;
        sampleCanvas.height = SAMPLE_SIZE;
        sampleCtx = sampleCanvas.getContext('2d', {willReadFrequently: true})!;
        sampleCtx.imageSmoothingEnabled = false;
    }
    try {
        sampleCtx.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        sampleCtx.drawImage(canvas, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        return sampleCtx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
    } catch {
        // A canvas with cross-origin images can't be read, and taints the sample
        sampleCtx = null;
        return null;
    }
}

function hasSiteFilter(canvas: HTMLCanvasElement): boolean {
    return !canvas.hasAttribute(IMG_ATTR) && getComputedStyle(canvas).filter !== 'none';
}

function checkChart(chart: Element): void {
    const canvases = Array.from(chart.querySelectorAll('canvas'));
    // The largest canvas is the bottom one of the main pane, which paints the
    // background. The one over it, for the crosshair, has the same size.
    let main: HTMLCanvasElement | null = null;
    canvases.forEach((canvas) => {
        if (!main || canvas.width * canvas.height > main.width * main.height) {
            main = canvas;
        }
    });
    if (!main) {
        return;
    }
    const pixels = shouldSkipCanvas(main) || hasSiteFilter(main) ? null : samplePixels(main);
    const isLight = pixels !== null && isLightBackdrop(pixels);
    canvases.forEach((canvas) => {
        if (!isLight) {
            canvas.removeAttribute(IMG_ATTR);
        } else if (canvas.getAttribute(IMG_ATTR) !== 'document') {
            canvas.setAttribute(IMG_ATTR, 'document');
        }
    });
}

function scheduleCheck(): void {
    if (checkTimer !== null || charts.size === 0) {
        return;
    }
    const isNew = performance.now() - lastCanvasTime < NEW_CHART_PERIOD_MS;
    checkTimer = window.setTimeout(checkCharts, isNew ? NEW_CHART_CHECK_MS : CHART_CHECK_MS);
}

function checkCharts(): void {
    checkTimer = null;
    charts.forEach((chart) => {
        if (!chart.isConnected) {
            charts.delete(chart);
        } else if (!document.hidden) {
            checkChart(chart);
        }
    });
    scheduleCheck();
}

export function registerChartCanvas(canvas: HTMLCanvasElement): void {
    const chart = canvas.closest(CHART_SELECTOR);
    if (!chart) {
        return;
    }
    charts.add(chart);
    lastCanvasTime = performance.now();
    if (checkTimer !== null) {
        clearTimeout(checkTimer);
    }
    checkTimer = window.setTimeout(checkCharts);
}

export function startChartSoftening(shouldSkip: (canvas: HTMLCanvasElement) => boolean): void {
    shouldSkipCanvas = shouldSkip;
}

export function stopChartSoftening(): void {
    if (checkTimer !== null) {
        clearTimeout(checkTimer);
        checkTimer = null;
    }
    charts.clear();
    sampleCtx = null;
}
