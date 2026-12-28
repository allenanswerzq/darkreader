import '../support/polyfills';
import {DEFAULT_THEME} from '../../../src/defaults';
import {createOrUpdateDynamicTheme, removeDynamicTheme} from '../../../src/inject/dynamic-theme';
import {timeout} from '../support/test-utils';

const theme = {
    ...DEFAULT_THEME,
    darkSchemeBackgroundColor: 'rgb(25, 62, 88)',
    darkSchemeTextColor: 'rgb(238, 226, 204)',
};
let container: HTMLElement;

const getKind = (element: Element) => element.getAttribute('data-darkreader-img');
const getFilter = (element: Element) => getComputedStyle(element).filter;

function paint(canvas: HTMLCanvasElement, background: string, ink: string) {
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = ink;
    for (let y = 20; y < canvas.height; y += 40) {
        ctx.fillRect(20, y, canvas.width - 60, 4);
    }
}

function createDocumentURL() {
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 300;
    paint(canvas, 'white', 'black');
    return canvas.toDataURL();
}

// The markup of React Native Web, which x.com uses
async function createBackgroundImage(size: number) {
    const url = createDocumentURL();
    const wrapper = document.createElement('div');
    wrapper.style.cssText = `position: relative; width: ${size}px; height: ${size}px;`;
    wrapper.innerHTML = [
        `<div style="position: absolute; inset: 0; filter: brightness(1); background-image: url(&quot;${url}&quot;);"></div>`,
        `<img src="${url}" style="position: absolute; width: 100%; height: 100%; opacity: 0;">`,
    ].join('');
    container.append(wrapper);
    const img = wrapper.querySelector('img')!;
    await img.decode();
    return {img, background: wrapper.firstElementChild as HTMLElement};
}

function createCanvas(parent: Element) {
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 300;
    parent.append(canvas);
    return canvas;
}

beforeEach(() => {
    container = document.body;
    container.innerHTML = '';
});

afterEach(() => {
    removeDynamicTheme();
    document.body.classList.remove('chart-page');
    container.innerHTML = '';
});

describe('WHITE IMAGES', () => {
    it('should soften the background that shows an invisible image', async () => {
        const {img, background} = await createBackgroundImage(300);
        createOrUpdateDynamicTheme(theme, null, false);
        await timeout(500);
        expect(getKind(background)).toBe('document');
        expect(getFilter(background)).toContain('darkreader-img-doc');
        expect(getKind(img)).toBe(null);
    });

    it('should only dim small ones', async () => {
        const {background} = await createBackgroundImage(40);
        createOrUpdateDynamicTheme(theme, null, false);
        await timeout(500);
        expect(getKind(background)).toBe('white-photo');
    });

    it('should soften a background that comes after its image', async () => {
        createOrUpdateDynamicTheme(theme, null, false);
        for (const [size, kind] of [[300, 'document'], [40, 'white-photo']] as const) {
            const {img, background} = await createBackgroundImage(size);
            const {backgroundImage} = background.style;
            background.style.backgroundImage = '';
            await timeout(500);
            expect(getKind(img)).toBe('document');
            background.style.backgroundImage = backgroundImage;
            await timeout(100);
            expect(getKind(background)).toBe(kind);
            expect(getKind(img)).toBe(null);
        }
    });

    it('should soften images again after the theme was removed', async () => {
        const {background} = await createBackgroundImage(300);
        createOrUpdateDynamicTheme(theme, null, false);
        await timeout(500);
        removeDynamicTheme();
        expect(getKind(background)).toBe(null);
        createOrUpdateDynamicTheme(theme, null, false);
        await timeout(500);
        expect(getKind(background)).toBe('document');
    });
});

describe('CHARTS', () => {
    it('should give light charts the theme colors, until they turn dark', async () => {
        document.body.classList.add('chart-page');
        const chart = document.createElement('div');
        chart.classList.add('chart-container');
        container.append(chart);
        const main = createCanvas(chart);
        const crosshair = createCanvas(chart);
        paint(main, '#f8f8f9', '#089981');
        createOrUpdateDynamicTheme(theme, null, false);
        await timeout(500);
        expect(getFilter(main)).toContain('darkreader-img-doc');
        expect(getFilter(crosshair)).toContain('darkreader-img-doc');

        paint(main, '#101010', '#089981');
        await timeout(500);
        expect(getFilter(main)).toBe('none');
        expect(getFilter(crosshair)).toBe('none');
    });

    it('should leave other canvases alone', async () => {
        const canvas = createCanvas(container);
        paint(canvas, 'white', 'black');
        createOrUpdateDynamicTheme(theme, null, false);
        await timeout(500);
        expect(getFilter(canvas)).toBe('none');
    });
});

describe('INLINE STYLES', () => {
    it('should handle all changes made within a frame', async () => {
        container.innerHTML = '<p style="color: white">1</p><p style="color: white">2</p><p style="color: white">3</p>';
        createOrUpdateDynamicTheme(theme, null, false);
        await timeout(100);
        const elements = Array.from(container.querySelectorAll('p'));
        await new Promise((resolve) => requestAnimationFrame(resolve));
        for (const element of elements) {
            element.setAttribute('style', 'color: black');
            await Promise.resolve();
        }
        await timeout(100);
        elements.forEach((element) => {
            expect(element.style.getPropertyValue('--darkreader-inline-color')).not.toBe('');
        });
    });
});
