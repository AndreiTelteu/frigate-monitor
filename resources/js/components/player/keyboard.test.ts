import { describe, expect, it, vi } from 'vitest';

import {
    FRAME_STEP_SECONDS,
    allowsRepeat,
    clampedSeek,
    isTextEntry,
    seekMedia,
    shortcutFor,
    stepFrame,
    type ShortcutEvent,
} from './keyboard';

function press(key: string, extra: Partial<ShortcutEvent> = {}): ShortcutEvent {
    return {
        key,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        target: null,
        ...extra,
    };
}

describe('keyboard contract', () => {
    it('maps every documented shortcut', () => {
        expect(shortcutFor(press(' '))).toEqual({ kind: 'toggle-play' });
        expect(shortcutFor(press('k'))).toEqual({ kind: 'toggle-play' });
        expect(shortcutFor(press('K'))).toEqual({ kind: 'toggle-play' });

        expect(shortcutFor(press('ArrowLeft'))).toEqual({ kind: 'seek', seconds: -5 });
        expect(shortcutFor(press('ArrowRight'))).toEqual({ kind: 'seek', seconds: 5 });
        expect(shortcutFor(press('ArrowLeft', { shiftKey: true }))).toEqual({
            kind: 'seek',
            seconds: -30,
        });
        expect(shortcutFor(press('ArrowRight', { shiftKey: true }))).toEqual({
            kind: 'seek',
            seconds: 30,
        });

        expect(shortcutFor(press('['))).toEqual({ kind: 'previous-event' });
        expect(shortcutFor(press(']'))).toEqual({ kind: 'next-event' });

        expect(shortcutFor(press(','))).toEqual({ kind: 'step-frame', direction: -1 });
        expect(shortcutFor(press('.'))).toEqual({ kind: 'step-frame', direction: 1 });

        expect(shortcutFor(press('f'))).toEqual({ kind: 'toggle-fullscreen' });
        expect(shortcutFor(press('F'))).toEqual({ kind: 'toggle-fullscreen' });
        expect(shortcutFor(press('m'))).toEqual({ kind: 'toggle-mute' });
        expect(shortcutFor(press('M'))).toEqual({ kind: 'toggle-mute' });

        expect(shortcutFor(press('1'))).toEqual({ kind: 'set-rate', rate: 1 });
        expect(shortcutFor(press('2'))).toEqual({ kind: 'set-rate', rate: 1.5 });
        expect(shortcutFor(press('3'))).toEqual({ kind: 'set-rate', rate: 2 });
        expect(shortcutFor(press('4'))).toEqual({ kind: 'set-rate', rate: 4 });
    });

    it('maps digits by physical key so an AZERTY layout still changes speed', () => {
        expect(shortcutFor(press('&', { code: 'Digit1' }))).toEqual({ kind: 'set-rate', rate: 1 });
        expect(shortcutFor(press('é', { code: 'Digit2' }))).toEqual({ kind: 'set-rate', rate: 1.5 });
    });

    it('leaves browser and OS chords alone', () => {
        expect(shortcutFor(press(' ', { ctrlKey: true }))).toBeNull();
        expect(shortcutFor(press('f', { metaKey: true }))).toBeNull();
        expect(shortcutFor(press('ArrowRight', { altKey: true }))).toBeNull();
    });

    it('ignores shortcuts while a form field has focus', () => {
        for (const tag of ['input', 'textarea', 'select']) {
            const element = document.createElement(tag);

            expect(isTextEntry(element)).toBe(true);
            expect(shortcutFor(press(' ', { target: element }))).toBeNull();
        }

        const editable = document.createElement('div');

        Object.defineProperty(editable, 'isContentEditable', { value: true });

        expect(isTextEntry(editable)).toBe(true);
        expect(shortcutFor(press('ArrowRight', { target: editable }))).toBeNull();

        expect(isTextEntry(document.createElement('div'))).toBe(false);
        expect(isTextEntry(null)).toBe(false);
    });

    it('ignores keys it does not own', () => {
        expect(shortcutFor(press('t'))).toBeNull();
        expect(shortcutFor(press('c'))).toBeNull();
        expect(shortcutFor(press('Enter'))).toBeNull();
        expect(shortcutFor(press('0'))).toBeNull();
    });

    it('lets only seeks and frame steps repeat while a key is held', () => {
        expect(allowsRepeat({ kind: 'seek', seconds: 5 })).toBe(true);
        expect(allowsRepeat({ kind: 'step-frame', direction: 1 })).toBe(true);
        expect(allowsRepeat({ kind: 'toggle-play' })).toBe(false);
        expect(allowsRepeat({ kind: 'toggle-mute' })).toBe(false);
        expect(allowsRepeat({ kind: 'toggle-fullscreen' })).toBe(false);
        expect(allowsRepeat({ kind: 'set-rate', rate: 2 })).toBe(false);
        expect(allowsRepeat({ kind: 'previous-event' })).toBe(false);
        expect(allowsRepeat({ kind: 'next-event' })).toBe(false);
    });
});

describe('seek helpers', () => {
    it('clamps a seek into the media element range', () => {
        expect(clampedSeek(10, 5, 60)).toBe(15);
        expect(clampedSeek(10, -50, 60)).toBe(0);
        expect(clampedSeek(58, 30, 60)).toBe(60);
        expect(clampedSeek(Number.NaN, 5, 60)).toBe(5);
        expect(clampedSeek(10, 5, Number.NaN)).toBe(15);
        expect(clampedSeek(10, 5, Number.POSITIVE_INFINITY)).toBe(15);
    });

    it('writes the clamped position onto the element', () => {
        const media = { currentTime: 58, duration: 60, pause: () => undefined };

        expect(seekMedia(media, 30)).toBe(60);
        expect(media.currentTime).toBe(60);
    });

    it('pauses before stepping one frame so the step is visible', () => {
        const pause = vi.fn();
        const media = { currentTime: 10, duration: 60, pause };

        expect(stepFrame(media, 1)).toBeCloseTo(10 + FRAME_STEP_SECONDS);
        expect(pause).toHaveBeenCalledTimes(1);
        expect(media.currentTime).toBeCloseTo(10 + FRAME_STEP_SECONDS);

        expect(stepFrame(media, -1)).toBeCloseTo(10);
        expect(pause).toHaveBeenCalledTimes(2);
    });

    it('never steps before the start of the recording', () => {
        const media = { currentTime: 0, duration: 60, pause: () => undefined };

        expect(stepFrame(media, -1)).toBe(0);
        expect(media.currentTime).toBe(0);
    });
});
