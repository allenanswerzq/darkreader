import type {Theme, UserSettings} from '../definitions';

import {logInfo, logWarn} from './utils/log';

export const OMARCHY_THEME_HOST = 'com.moonpie.omarchy_theme';

export interface OmarchyThemePayload {
    themeName: string;
    generation: string;
    mode: 'dark' | 'light';
    background: string;
    foreground: string;
    darkBackground: string | null;
    lighterBackground: string | null;
    muted: string | null;
    accent: string | null;
    selection: string | null;
    selectionForeground: string | null;
}

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 15000, 30000];

export function normalizeHexColor(value: unknown): string | null {
    if (typeof value !== 'string') {
        return null;
    }
    const trimmed = value.trim();
    if (!HEX_COLOR_RE.test(trimmed)) {
        return null;
    }
    return trimmed.toLowerCase();
}

export function parseOmarchyThemeMessage(raw: unknown): OmarchyThemePayload | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return null;
    }
    const msg = raw as Record<string, unknown>;
    if (msg.type !== 'theme') {
        return null;
    }
    const mode = msg.mode === 'light' ? 'light' : msg.mode === 'dark' ? 'dark' : null;
    const background = normalizeHexColor(msg.background);
    const foreground = normalizeHexColor(msg.foreground);
    if (!mode || !background || !foreground) {
        return null;
    }
    return {
        themeName: typeof msg.themeName === 'string' ? msg.themeName : '',
        generation: typeof msg.generation === 'string' ? msg.generation : '',
        mode,
        background,
        foreground,
        darkBackground: normalizeHexColor(msg.darkBackground),
        lighterBackground: normalizeHexColor(msg.lighterBackground),
        muted: normalizeHexColor(msg.muted),
        accent: normalizeHexColor(msg.accent),
        selection: normalizeHexColor(msg.selection),
        selectionForeground: normalizeHexColor(msg.selectionForeground),
    };
}

function buildThemePatch(payload: OmarchyThemePayload): Partial<Theme> {
    const mode: Theme['mode'] = payload.mode === 'light' ? 0 : 1;
    const schemePatch: Partial<Theme> = mode === 1 ? {
        darkSchemeBackgroundColor: payload.background,
        darkSchemeTextColor: payload.foreground,
        darkColorScheme: 'Default',
    } : {
        lightSchemeBackgroundColor: payload.background,
        lightSchemeTextColor: payload.foreground,
        lightColorScheme: 'Default',
    };
    return {
        mode,
        ...schemePatch,
        selectionColor: payload.selection ?? payload.accent ?? 'auto',
        scrollbarColor: 'auto',
        accentColor: payload.accent ?? '',
    };
}

function hasThemeChanges(current: Theme, patch: Partial<Theme>): boolean {
    for (const key of Object.keys(patch) as Array<keyof Theme>) {
        const currentValue = key === 'accentColor' ? (current.accentColor ?? '') : current[key];
        if (currentValue !== patch[key]) {
            return true;
        }
    }
    return false;
}

export function buildOmarchySettingsPatch(
    current: UserSettings,
    payload: OmarchyThemePayload,
): Partial<UserSettings> | null {
    const themePatch = buildThemePatch(payload);
    const settingsPatch: Partial<UserSettings> = {};
    let changed = false;

    if (hasThemeChanges(current.theme, themePatch)) {
        settingsPatch.theme = {...current.theme, ...themePatch};
        changed = true;
    }

    let customThemesChanged = false;
    const updatedCustomThemes = current.customThemes.map((site) => {
        if (!site.builtIn || !hasThemeChanges(site.theme, themePatch)) {
            return site;
        }
        customThemesChanged = true;
        return {
            ...site,
            theme: {...site.theme, ...themePatch},
        };
    });
    if (customThemesChanged) {
        settingsPatch.customThemes = updatedCustomThemes;
        changed = true;
    }

    if (current.automation.enabled) {
        settingsPatch.automation = {
            ...current.automation,
            enabled: false,
        };
        changed = true;
    }

    return changed ? settingsPatch : null;
}

type ThemeHandler = (payload: OmarchyThemePayload) => Promise<void> | void;

export default class OmarchyThemeSync {
    private static port: chrome.runtime.Port | null = null;
    private static handler: ThemeHandler | null = null;
    private static reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    private static reconnectAttempt = 0;
    private static initialResolve: (() => void) | null = null;

    static start(onTheme: ThemeHandler, initialTimeoutMs = 300): Promise<void> {
        OmarchyThemeSync.handler = onTheme;
        if (typeof chrome === 'undefined' || !chrome.runtime?.connectNative) {
            return Promise.resolve();
        }

        return new Promise<void>((resolve) => {
            let settled = false;
            const finish = () => {
                if (settled) {
                    return;
                }
                settled = true;
                clearTimeout(timeoutId);
                OmarchyThemeSync.initialResolve = null;
                resolve();
            };

            const timeoutId = setTimeout(finish, initialTimeoutMs);
            OmarchyThemeSync.initialResolve = finish;
            OmarchyThemeSync.connect();
        });
    }

    static ensureConnected(): void {
        if (!OmarchyThemeSync.handler || OmarchyThemeSync.port) {
            return;
        }
        if (typeof chrome === 'undefined' || !chrome.runtime?.connectNative) {
            return;
        }
        OmarchyThemeSync.clearReconnectTimer();
        OmarchyThemeSync.connect();
    }

    private static clearReconnectTimer(): void {
        if (OmarchyThemeSync.reconnectTimer !== null) {
            clearTimeout(OmarchyThemeSync.reconnectTimer);
            OmarchyThemeSync.reconnectTimer = null;
        }
    }

    private static scheduleReconnect(): void {
        if (!OmarchyThemeSync.handler || OmarchyThemeSync.reconnectTimer !== null) {
            return;
        }
        const delay = RECONNECT_DELAYS_MS[Math.min(OmarchyThemeSync.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
        OmarchyThemeSync.reconnectAttempt++;
        OmarchyThemeSync.reconnectTimer = setTimeout(() => {
            OmarchyThemeSync.reconnectTimer = null;
            OmarchyThemeSync.connect();
        }, delay);
    }

    private static connect(): void {
        if (OmarchyThemeSync.port || !OmarchyThemeSync.handler) {
            return;
        }
        let port: chrome.runtime.Port;
        try {
            port = chrome.runtime.connectNative(OMARCHY_THEME_HOST);
        } catch (err) {
            logWarn('Omarchy theme host unavailable:', err);
            OmarchyThemeSync.initialResolve?.();
            OmarchyThemeSync.scheduleReconnect();
            return;
        }

        OmarchyThemeSync.port = port;

        port.onMessage.addListener((raw: unknown) => {
            const payload = parseOmarchyThemeMessage(raw);
            if (!payload) {
                return;
            }
            OmarchyThemeSync.reconnectAttempt = 0;
            logInfo('Omarchy theme received:', payload.themeName || payload.mode, payload.background, payload.foreground);
            Promise.resolve(OmarchyThemeSync.handler?.(payload))
                .catch((err) => logWarn('Failed to apply Omarchy theme:', err))
                .finally(() => {
                    OmarchyThemeSync.initialResolve?.();
                });
        });

        port.onDisconnect.addListener(() => {
            const lastError = chrome.runtime.lastError?.message;
            if (lastError) {
                logWarn('Omarchy theme host disconnected:', lastError);
            }
            if (OmarchyThemeSync.port === port) {
                OmarchyThemeSync.port = null;
            }
            OmarchyThemeSync.initialResolve?.();
            OmarchyThemeSync.scheduleReconnect();
        });
    }
}
