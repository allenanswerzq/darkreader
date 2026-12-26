import '../support/polyfills';
import {DEFAULT_THEME} from '../../../src/defaults';
import {createOrUpdateDynamicTheme, removeDynamicTheme} from '../../../src/inject/dynamic-theme';
import {multiline, timeout} from '../support/test-utils';

const theme = {
    ...DEFAULT_THEME,
    contrast: 100,
    darkSchemeBackgroundColor: 'rgb(25, 62, 88)',
    darkSchemeTextColor: 'rgb(238, 226, 204)',
};
const THEME_BACKGROUND = 'rgb(25, 62, 88)';
let container: HTMLElement;

const getBackground = (selector: string) => getComputedStyle(document.querySelector(selector)!).backgroundColor;
const getLightness = (color: string) => {
    const [r, g, b] = color.match(/[\d.]+/g)!.map(Number);
    return (Math.max(r, g, b) + Math.min(r, g, b)) / 510;
};

function createPage(...html: string[]) {
    container.innerHTML = multiline(
        '<style>',
        '    :root { --page: 255 255 255; --card: 240 240 240; }',
        '    .dark { --page: 30 34 45; --card: 36 45 56; }',
        '    .page { background: rgb(var(--page)); position: fixed; inset: 0; transition: background-color 0.2s; }',
        '    .card { background: rgb(var(--card)); }',
        '    .surface, .icon { background-color: currentcolor; }',
        '    .icon { display: block; height: 2px; }',
        '    .label { color: #dbdbdb; }',
        '</style>',
        '<div class="page">',
        '    <div class="card">Card</div>',
        ...html,
        '</div>',
    );
}

beforeEach(() => {
    sessionStorage.clear();
    container = document.body;
    container.innerHTML = '';
});

afterEach(() => {
    removeDynamicTheme();
    document.documentElement.classList.remove('dark');
    container.innerHTML = '';
    sessionStorage.clear();
});

describe('SITES THAT ARE DARK ALREADY', () => {
    it('should use the theme background for the page and lift its cards', async () => {
        document.documentElement.classList.add('dark');
        createPage();
        createOrUpdateDynamicTheme(theme, null, false);
        await timeout(1000);
        expect(getBackground('.page')).toBe(THEME_BACKGROUND);
        const cardLift = getLightness(getBackground('.card')) - getLightness(THEME_BACKGROUND);
        expect(cardLift).toBeGreaterThan(0.02);
        expect(cardLift).toBeLessThan(0.06);
    });

    it('should keep a see-through sticky header in the color of the page', async () => {
        container.innerHTML = multiline(
            '<style>',
            '    .page { background: #000; position: fixed; inset: 0; }',
            '    .header { background-color: rgba(0, 0, 0, 0.65); }',
            '</style>',
            '<div class="page"><div class="header">For you</div></div>',
        );
        createOrUpdateDynamicTheme(theme, null, false);
        await timeout(1000);
        expect(getBackground('.page')).toBe(THEME_BACKGROUND);
        expect(getBackground('.header')).toBe('rgba(25, 62, 88, 0.65)');
    });

    it('should follow the site when it switches its mode', async () => {
        createPage();
        createOrUpdateDynamicTheme(theme, null, false);
        await timeout(1000);
        const lightCard = getBackground('.card');
        expect(getBackground('.page')).toBe(THEME_BACKGROUND);

        document.documentElement.classList.add('dark');
        await timeout(1000);
        const darkCard = getBackground('.card');
        expect(getBackground('.page')).toBe(THEME_BACKGROUND);
        expect(darkCard).not.toBe(lightCard);

        document.documentElement.classList.remove('dark');
        await timeout(1000);
        expect(getBackground('.card')).toBe(lightCard);

        document.documentElement.classList.add('dark');
        await timeout(1000);
        expect(getBackground('.card')).toBe(darkCard);
    });

    it('should not use the text color for a surface behind other text', async () => {
        document.documentElement.classList.add('dark');
        createPage(
            '<div style="color: rgba(0, 0, 0, 0.5)">',
            '    <div class="surface"><span class="label">Label</span></div>',
            '    <i class="icon"></i>',
            '</div>',
        );
        createOrUpdateDynamicTheme(theme, null, false);
        await timeout(1000);
        expect(getLightness(getBackground('.surface'))).toBeLessThan(0.1);
        expect(getLightness(getComputedStyle(document.querySelector('.label')!).color)).toBeGreaterThan(0.6);
        expect(getLightness(getBackground('.icon'))).toBeGreaterThan(0.6);
    });
});
