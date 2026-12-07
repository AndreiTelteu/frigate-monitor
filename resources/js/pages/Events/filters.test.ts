import { describe, expect, it } from 'vitest';

import { clearFilters, eventPageUrl, filtersToQuery } from '../../lib/events';

import {
    draftFromFilters,
    emptyDraft,
    filtersFromDraft,
    isDraftEmpty,
    localInputToEpoch,
    toggleCamera,
} from './filters';

describe('filtersFromDraft', () => {
    it('turns the form fields into the URL vocabulary', () => {
        const base = clearFilters();
        const filters = filtersFromDraft(
            {
                ...emptyDraft(),
                cameras: ['curte'],
                labels: 'person',
                subLabels: 'alice, delivery van',
                zones: 'driveway',
                minScore: '0.5',
                hasClip: 'true',
                inProgress: 'false',
                q: '  plate  ',
                sort: 'score_desc',
            },
            base,
        );

        const params = new URLSearchParams(filtersToQuery(filters));

        expect(params.getAll('cameras')).toEqual(['curte']);
        expect(params.get('labels')).toBe('person');
        expect(params.getAll('sub_labels')).toEqual(['alice', 'delivery van']);
        expect(params.get('zones')).toBe('driveway');
        expect(params.get('min_score')).toBe('0.5');
        expect(params.get('has_clip')).toBe('1');
        expect(params.get('in_progress')).toBe('0');
        expect(params.get('q')).toBe('plate');
        expect(params.get('sort')).toBe('score_desc');
    });

    it('clamps a score the API would reject rather than emptying the grid', () => {
        const filters = filtersFromDraft({ ...emptyDraft(), minScore: '2', maxScore: '-1' });

        expect(filters.minScore).toBe(1);
        expect(filters.maxScore).toBe(0);
    });

    it('clearing a text field removes the parameter from the URL', () => {
        const base = clearFilters();
        const filled = filtersFromDraft({ ...emptyDraft(), subLabels: 'alice' }, base);

        expect(eventPageUrl(filled)).toContain('sub_labels=alice');

        const cleared = filtersFromDraft({ ...emptyDraft(), subLabels: '  ' }, base);

        expect(eventPageUrl(cleared)).toBe('/events');
    });

    it('keeps the page size and untouched fields from the base filters', () => {
        const base = clearFilters(100);
        const filters = filtersFromDraft({ ...emptyDraft(), cameras: ['curte'] }, base);

        expect(filters.limit).toBe(100);
        expect(filters.offset).toBe(0);
        expect(filters.sort).toBe('date_desc');
    });
});

describe('draftFromFilters', () => {
    it('round-trips the filter object back through the form', () => {
        const filters = {
            ...clearFilters(),
            cameras: ['curte', 'gradina'],
            labels: ['person'],
            subLabels: ['alice'],
            zones: ['driveway', 'garden'],
            after: 1_700_000_000,
            before: 1_700_100_000,
            minScore: 0.25,
            maxScore: 0.75,
            hasClip: true,
            inProgress: false,
            q: 'van',
            sort: 'date_asc' as const,
        };

        const draft = draftFromFilters(filters);

        expect(draft).toMatchObject({
            cameras: ['curte', 'gradina'],
            labels: 'person',
            subLabels: 'alice',
            zones: 'driveway, garden',
            minScore: '0.25',
            maxScore: '0.75',
            hasClip: 'true',
            inProgress: 'false',
            q: 'van',
            sort: 'date_asc',
        });

        const back = filtersFromDraft(draft, filters);

        expect(back.cameras).toEqual(['curte', 'gradina']);
        expect(back.labels).toEqual(['person']);
        expect(back.subLabels).toEqual(['alice']);
        expect(back.zones).toEqual(['driveway', 'garden']);
        expect(back.after).toBe(1_700_000_000);
        expect(back.before).toBe(1_700_100_000);
        expect(back.minScore).toBe(0.25);
        expect(back.maxScore).toBe(0.75);
        expect(back.hasClip).toBe(true);
        expect(back.inProgress).toBe(false);
        expect(back.q).toBe('van');
        expect(back.sort).toBe('date_asc');
    });

    it('renders a cleared filter back as an empty control', () => {
        const draft = draftFromFilters(clearFilters());

        expect(draft.after).toBe('');
        expect(draft.before).toBe('');
        expect(draft.minScore).toBe('');
        expect(draft.hasClip).toBe('');
        expect(draft.inProgress).toBe('');
        expect(draft.q).toBe('');
        expect(isDraftEmpty(draft)).toBe(true);
    });
});

describe('emptyDraft and toggleCamera', () => {
    it('reset builds the unfiltered URL', () => {
        expect(eventPageUrl(filtersFromDraft(emptyDraft()))).toBe('/events');
    });

    it('toggles a camera on and off', () => {
        const on = toggleCamera(emptyDraft(), 'curte');

        expect(on.cameras).toEqual(['curte']);
        expect(toggleCamera(on, 'curte').cameras).toEqual([]);
        expect(isDraftEmpty(on)).toBe(false);
    });
});

describe('localInputToEpoch', () => {
    it('treats an empty input as no bound', () => {
        expect(localInputToEpoch('')).toBeNull();
        expect(localInputToEpoch('not a date')).toBeNull();
    });

    it('reads the datetime-local value in the browser zone', () => {
        expect(localInputToEpoch('2026-12-07T10:30')).toBe(
            Math.floor(new Date(2026, 11, 7, 10, 30).getTime() / 1000),
        );
    });
});
