import '../support/polyfills';
import {DEFAULT_THEME} from '../../../src/defaults';
import type {DynamicThemeFix} from '../../../src/definitions';
import {FilterMode} from '../../../src/generators/css-filter';
import {parseDynamicThemeFixes} from '../../../src/generators/dynamic-theme';
import {createOrUpdateDynamicTheme, removeDynamicTheme} from '../../../src/inject/dynamic-theme';
import {findRelevantFix} from '../../../src/inject/dynamic-theme/fixes';
import {removeNode} from '../../../src/inject/utils/dom';
import {multiline, timeout} from '../support/test-utils';

let container: HTMLElement;

beforeEach(() => {
    container = document.body;
    container.innerHTML = '';
});

afterEach(() => {
    removeDynamicTheme();
    container.innerHTML = '';
    removeNode(document.head.querySelector('meta[name="darkreader-lock"]'));
});

describe('FIXES', () => {
    it('should add custom attributes to root element', () => {
        createOrUpdateDynamicTheme(DEFAULT_THEME, null, false);
        expect(document.documentElement.getAttribute(`data-darkreader-mode`)).toBe('dynamic');
        expect(document.documentElement.getAttribute('data-darkreader-scheme')).toBe('dark');

        createOrUpdateDynamicTheme({...DEFAULT_THEME, mode: FilterMode.light}, null, false);
        expect(document.documentElement.getAttribute('data-darkreader-scheme')).toBe('dimmed');
    });

    it('should invert selectors', async () => {
        container.innerHTML = multiline(
            '<div class="logo">Some logo</div>',
        );
        const fixes: DynamicThemeFix[] = [{
            url: ['*'],
            invert: ['.logo'],
            css: '',
            ignoreInlineStyle: [],
            ignoreImageAnalysis: [],
            ignoreCSSUrl: [],
            disableStyleSheetsProxy: false,
            disableCustomElementRegistryProxy: false,
        }];
        createOrUpdateDynamicTheme(DEFAULT_THEME, fixes, false);
        expect(getComputedStyle(container.querySelector('.logo')!).filter).toBe('invert(1) hue-rotate(180deg) contrast(0.9)');
    });

    it('should insert CSS', async () => {
        container.innerHTML = multiline(
            '<p class="text">Some text need to be red</p>',
        );
        const fixes: DynamicThemeFix[] = [{
            url: ['*'],
            invert: [''],
            css: '.text { color: red }',
            ignoreInlineStyle: [],
            ignoreImageAnalysis: [],
            ignoreCSSUrl: [],
            disableStyleSheetsProxy: false,
            disableCustomElementRegistryProxy: false,
        }];
        createOrUpdateDynamicTheme(DEFAULT_THEME, fixes, false);
        expect(getComputedStyle(container.querySelector('.text')!).color).toBe('rgb(255, 0, 0)');
    });

    it('should suppress YouTube ambient colors and keep its search placeholder readable in both schemes', async () => {
        const config = await (await fetch('/base/src/config/dynamic-theme-fixes.config')).text();
        const fixes = parseDynamicThemeFixes(config).filter(({url}) => url[0] === '*' || url[0] === 'youtube.com');
        expect(fixes.length).toBe(2);
        expect(findRelevantFix('https://www.youtube.com/watch?v=D23uPuasZdE', fixes)).toBe(1);
        // Apply the real site fix on Karma's local origin without changing the config.
        const localFixes = [fixes[0], {...fixes[1], url: [location.host]}];
        container.innerHTML = multiline(
            '<style>',
            '    #cinematics { display: block; }',
            '    yt-searchbox .ytSearchboxComponentInput::placeholder { color: #757575; opacity: 0.5; }',
            '</style>',
            '<yt-searchbox><input class="ytSearchboxComponentInput" placeholder="Search"><textarea class="ytSearchboxComponentInput" placeholder="Search or ask a question"></textarea></yt-searchbox>',
            '<input class="other-placeholder" placeholder="Other">',
            '<div id="cinematics"><canvas></canvas></div>',
            '<video></video><img><canvas></canvas>',
        );
        const ambient = container.querySelector<HTMLElement>('#cinematics')!;
        const inputs = Array.from(container.querySelectorAll<HTMLElement>('yt-searchbox .ytSearchboxComponentInput'));
        const otherInput = container.querySelector('.other-placeholder')!;
        const video = container.querySelector('video')!;
        const image = container.querySelector('img')!;
        const canvas = container.querySelector('body > canvas')!;
        const probe = document.createElement('span');
        probe.style.setProperty('color', 'var(--yt-spec-text-secondary)', 'important');
        inputs[0].parentElement!.append(probe);

        expect(getComputedStyle(ambient).display).toBe('block');
        for (const input of inputs) {
            expect(getComputedStyle(input, '::placeholder').opacity).toBe('0.5');
        }

        for (const mode of [FilterMode.dark, FilterMode.light]) {
            createOrUpdateDynamicTheme({...DEFAULT_THEME, mode}, localFixes, false);
            expect(getComputedStyle(ambient).display).toBe('none');
            expect(getComputedStyle(video).display).not.toBe('none');
            expect(getComputedStyle(image).display).not.toBe('none');
            expect(getComputedStyle(canvas).display).not.toBe('none');
            expect(getComputedStyle(otherInput, '::placeholder').opacity).toBe('0.5');
            expect(getComputedStyle(document.documentElement).getPropertyValue('--yt-spec-text-secondary').trim()).not.toBe('');
            for (const input of inputs) {
                const style = getComputedStyle(input, '::placeholder');
                expect(style.opacity).toBe('1');
                expect(style.color).toBe(getComputedStyle(probe).color);
                expect(style.color).not.toBe('rgb(117, 117, 117)');
            }
        }
    });

    it('should ignore inline style', async () => {
        container.innerHTML = multiline(
            '<p class="text" style="background-color: purple">Some text need to be red</p>',
        );
        const fixes: DynamicThemeFix[] = [{
            url: ['*'],
            invert: [''],
            css: '',
            ignoreInlineStyle: ['.text'],
            ignoreImageAnalysis: [],
            ignoreCSSUrl: [],
            disableStyleSheetsProxy: false,
            disableCustomElementRegistryProxy: false,
        }];
        createOrUpdateDynamicTheme(DEFAULT_THEME, fixes, false);
        expect(getComputedStyle(container.querySelector('.text')!).backgroundColor).toBe('rgb(128, 0, 128)');
    });

    it('should ignore styling when darkreader-lock detected', async () => {
        document.head.innerHTML = '<meta name="darkreader-lock">',
        container.innerHTML = multiline(
            '<style>',
            '    body {',
            '        background-color: pink !important;',
            '    }',
            '</style>',
        );
        createOrUpdateDynamicTheme(DEFAULT_THEME, null, false);

        expect(getComputedStyle(document.body).backgroundColor).toBe('rgb(255, 192, 203)');
    });

    it('should ignore styling when delayed darkreader-lock detected', async () => {
        container.innerHTML = multiline(
            '<style>',
            '    body {',
            '        background-color: pink !important;',
            '    }',
            '</style>',
        );
        createOrUpdateDynamicTheme(DEFAULT_THEME, null, false);

        expect(getComputedStyle(container).backgroundColor).toBe('rgb(89, 0, 16)');
        const metaElement: HTMLMetaElement = document.createElement('meta');
        metaElement.name = 'darkreader-lock';
        document.head.appendChild(metaElement);
        await timeout(100);

        expect(getComputedStyle(container).backgroundColor).toBe('rgb(255, 192, 203)');
    });
});
