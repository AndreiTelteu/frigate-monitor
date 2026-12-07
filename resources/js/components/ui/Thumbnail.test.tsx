import { fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HOVER_PREVIEW_DELAY_MS } from '../../lib/thumbnails';

import Thumbnail from './Thumbnail';

const ID = '1796379544.703305-lsyqwz';

afterEach(() => {
    vi.useRealTimers();
});

describe('Thumbnail', () => {
    it('loads the first four cards eagerly with high priority and the rest lazily', () => {
        render(() => (
            <div>
                {[0, 1, 2, 3, 4].map((index) => (
                    <Thumbnail eventId={ID} alt={`card ${index}`} index={index} />
                ))}
            </div>
        ));

        const images = screen.getAllByRole('img');

        expect(images).toHaveLength(5);

        for (const image of images.slice(0, 4)) {
            expect(image.getAttribute('loading')).toBe('eager');
            expect(image.getAttribute('fetchpriority')).toBe('high');
        }

        expect(images[4].getAttribute('loading')).toBe('lazy');
        expect(images[4].hasAttribute('fetchpriority')).toBe(false);

        for (const image of images) {
            expect(image.getAttribute('decoding')).toBe('async');
            expect(image.getAttribute('width')).toBe('640');
            expect(image.getAttribute('height')).toBe('360');
        }
    });

    it('asks for the webp thumbnail through the proxy, keyed on the event id', () => {
        render(() => <Thumbnail eventId={` ${ID} `} alt="curte person" index={0} />);

        expect(screen.getByAltText('curte person').getAttribute('src')).toBe(
            `/frigate/api/events/${ID}/thumbnail.webp`,
        );
    });

    it('swaps a failed image for a placeholder in the same 16:9 box', () => {
        const { container } = render(() => (
            <Thumbnail eventId={ID} alt="curte person" index={0} />
        ));

        fireEvent(screen.getByAltText('curte person'), new Event('error'));

        expect(screen.queryByAltText('curte person')).toBeNull();
        expect(container.textContent).toContain('no thumbnail');
        expect((container.firstElementChild as HTMLElement).className).toContain('aspect-video');
    });

    it('shows the placeholder immediately when the event has no id', () => {
        const { container } = render(() => <Thumbnail eventId="  " alt="curte person" index={0} />);

        expect(container.querySelector('img')).toBeNull();
        expect(container.textContent).toContain('no thumbnail');
    });

    it('requests again when a reused card gets another event id', () => {
        const [id, setId] = createSignal(ID);
        const { container } = render(() => (
            <Thumbnail eventId={id()} alt="curte person" index={0} />
        ));

        fireEvent(screen.getByAltText('curte person'), new Event('error'));

        expect(container.textContent).toContain('no thumbnail');

        setId('1796379545.703305-abcdef');

        expect(screen.getByAltText('curte person').getAttribute('src')).toBe(
            '/frigate/api/events/1796379545.703305-abcdef/thumbnail.webp',
        );
        expect(container.textContent).not.toContain('no thumbnail');
    });

    it('never requests the preview gif while hover previews are off', () => {
        vi.useFakeTimers();

        const { container } = render(() => (
            <Thumbnail eventId={ID} alt="curte person" index={0} />
        ));

        fireEvent.mouseEnter(container.firstElementChild as HTMLElement);
        vi.advanceTimersByTime(HOVER_PREVIEW_DELAY_MS * 2);

        expect(container.querySelector('img[src*="preview.gif"]')).toBeNull();
    });

    it('requests the preview gif only after the hover delay once enabled', () => {
        vi.useFakeTimers();

        const { container } = render(() => (
            <Thumbnail eventId={ID} alt="curte person" index={0} hoverPreview />
        ));

        const box = container.firstElementChild as HTMLElement;

        fireEvent.mouseEnter(box);
        vi.advanceTimersByTime(HOVER_PREVIEW_DELAY_MS - 1);

        expect(container.querySelector('img[src*="preview.gif"]')).toBeNull();

        vi.advanceTimersByTime(1);

        expect(container.querySelector('img[src*="preview.gif"]')?.getAttribute('src')).toBe(
            `/frigate/api/events/${ID}/preview.gif`,
        );

        fireEvent.mouseLeave(box);

        expect(container.querySelector('img[src*="preview.gif"]')).toBeNull();
    });
});
