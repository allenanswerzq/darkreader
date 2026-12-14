import {DEFAULT_SETTINGS} from '../../../src/defaults';
import type {UserSettings} from '../../../src/definitions';
import {ThemeEngine} from '../../../src/generators/theme-engines';
import {buildOmarchySettingsPatch, normalizeHexColor, parseOmarchyThemeMessage} from '../../../src/background/omarchy-theme';
import {AutomationMode} from '../../../src/utils/automation';
import {validateSettings} from '../../../src/utils/validation';

function cloneSettings(overrides: Partial<UserSettings> = {}): UserSettings {
    return {
        ...JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
        ...overrides,
    };
}

describe('Omarchy theme sync', () => {
    test('normalizes valid hex colors and rejects invalid values', () => {
        expect(normalizeHexColor(' #193E58 ')).toBe('#193e58');
        expect(normalizeHexColor('#fff')).toBeNull();
        expect(normalizeHexColor('blue')).toBeNull();
        expect(normalizeHexColor(null)).toBeNull();
    });

    test('parses valid theme messages and ignores invalid ones', () => {
        expect(parseOmarchyThemeMessage(null)).toBeNull();
        expect(parseOmarchyThemeMessage({type: 'pong'})).toBeNull();
        expect(parseOmarchyThemeMessage({type: 'theme', mode: 'dark', background: 'bad', foreground: '#eee2cc'})).toBeNull();

        const parsed = parseOmarchyThemeMessage({
            type: 'theme',
            themeName: 'cumulus',
            generation: '42',
            mode: 'dark',
            background: '#193E58',
            foreground: '#EEE2CC',
            accent: '#77BAF3',
            selection: '#1A6492',
        });
        expect(parsed).toEqual({
            themeName: 'cumulus',
            generation: '42',
            mode: 'dark',
            background: '#193e58',
            foreground: '#eee2cc',
            darkBackground: null,
            lighterBackground: null,
            muted: null,
            accent: '#77baf3',
            selection: '#1a6492',
            selectionForeground: null,
        });
    });

    test('maps dark and light Omarchy themes while preserving user overrides', () => {
        const initial = cloneSettings({
            enabled: false,
            disabledFor: ['example.com'],
            automation: {
                enabled: true,
                mode: AutomationMode.SYSTEM,
                behavior: 'OnOff',
            },
        });
        initial.theme.brightness = 92;
        initial.customThemes.push({
            url: ['custom.example.com'],
            theme: {...initial.theme, darkSchemeBackgroundColor: '#111111'},
        });

        const darkPayload = parseOmarchyThemeMessage({
            type: 'theme',
            themeName: 'cumulus',
            mode: 'dark',
            background: '#193e58',
            foreground: '#eee2cc',
            accent: '#77baf3',
            selection: '#1a6492',
        })!;

        const darkPatch = buildOmarchySettingsPatch(initial, darkPayload);
        expect(darkPatch).not.toBeNull();
        expect(darkPatch!.theme!.mode).toBe(1);
        expect(darkPatch!.theme!.darkSchemeBackgroundColor).toBe('#193e58');
        expect(darkPatch!.theme!.darkSchemeTextColor).toBe('#eee2cc');
        expect(darkPatch!.theme!.selectionColor).toBe('#1a6492');
        expect(darkPatch!.theme!.scrollbarColor).toBe('auto');
        expect(darkPatch!.theme!.accentColor).toBe('#77baf3');
        expect(darkPatch!.theme!.brightness).toBe(92);
        expect(darkPatch!.automation).toEqual({
            enabled: false,
            mode: AutomationMode.SYSTEM,
            behavior: 'OnOff',
        });
        expect(darkPatch!.enabled).toBeUndefined();
        expect(darkPatch!.disabledFor).toBeUndefined();

        // Built-in customThemes update palette while keeping cssFilter; user customThemes stay untouched.
        const builtInSite = darkPatch!.customThemes!.find((site) => site.builtIn);
        const userSite = darkPatch!.customThemes!.find((site) => !site.builtIn);
        expect(builtInSite!.theme.engine).toBe(ThemeEngine.cssFilter);
        expect(builtInSite!.theme.darkSchemeBackgroundColor).toBe('#193e58');
        expect(userSite!.theme.darkSchemeBackgroundColor).toBe('#111111');

        const afterDark: UserSettings = {...initial, ...darkPatch};
        expect(validateSettings(JSON.parse(JSON.stringify(afterDark))).errors).toEqual([]);
        // Deduplicates identical theme updates.
        expect(buildOmarchySettingsPatch(afterDark, darkPayload)).toBeNull();

        const lightPayload = parseOmarchyThemeMessage({
            type: 'theme',
            themeName: 'catppuccin-latte',
            mode: 'light',
            background: '#eff1f5',
            foreground: '#4c4f69',
            accent: '#1e66f5',
        })!;

        const lightPatch = buildOmarchySettingsPatch(afterDark, lightPayload);
        expect(lightPatch).not.toBeNull();
        expect(lightPatch!.theme!.mode).toBe(0);
        expect(lightPatch!.theme!.lightSchemeBackgroundColor).toBe('#eff1f5');
        expect(lightPatch!.theme!.lightSchemeTextColor).toBe('#4c4f69');
        // Preserves dark scheme colors while updating light scheme colors.
        expect(lightPatch!.theme!.darkSchemeBackgroundColor).toBe('#193e58');
        // Falls back to accent when selection is omitted.
        expect(lightPatch!.theme!.selectionColor).toBe('#1e66f5');
        expect(lightPatch!.theme!.accentColor).toBe('#1e66f5');
        // Built-in filter sites follow light mode too.
        expect(lightPatch!.customThemes!.find((site) => site.builtIn)!.theme.mode).toBe(0);
    });
});
